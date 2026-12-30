import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import {
  BranchNamespaceConflictError,
  foldGitRefNameCase,
  getBranchAncestorNames,
  resolveBranchConflictOrFlatten
} from '../../git/refs/resolution/branch-namespace-conflict'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { hostWorktreeTargetForRepo } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { resolveCreatedWorktree } from '../creation/created-worktree-reconciliation'
import { isWorktreePathReserved } from '../creation/reserved-worktree-path'
import { getWorktreeCreateCandidate } from '../creation/worktree-create-candidates'
import {
  holdInFlightWorktreeCreate,
  openWorktreeCreatePathClaim,
  type WorktreeCreatePathClaim
} from '../creation/worktree-create-in-flight'
import { buildCreatedWorktreeMeta } from '../creation/worktree-create-meta'
import {
  computeWorkspaceRootAsync,
  computeWorktreePath,
  ensurePathWithinWorkspace,
  getWorktreePathSettings,
  sanitizeWorktreeName
} from '../paths/worktree-logic'
import { finishWorktreeBranchSegment } from '../paths/worktree-name-sanitization'
import type { WorktreePathSettings } from '../paths/worktree-path-settings'
import { releaseForgottenWorktreePaths } from '../removal/forgotten-worktree-paths'
import { receiveMoveBundle } from './move-bundle'
import { MoveGitError, requireMove, withMoveGit, type MoveGit } from './move-git'
import { moveRef, readFinishedMove, saveFinishedMove, type MoveBundle } from './move-record'
import { readChanges, type MoveState } from './move-snapshot'
import { moveWorkspaceRoot, readTreeBytes, requireMoveSpace } from './move-space'

type MoveTarget = {
  repo: Repo
  settings: WorktreePathSettings
  /** The branch this work is compared with, as in any other new workspace. */
  baseRef: string
  store: RuntimeStore
}

const running = new Map<string, Promise<void>>()

/** Always a new workspace. Once one is complete, a repeat of the same move returns it. */
export function createMoveWorkspace(
  target: MoveTarget,
  bundlePath: string,
  bundle: MoveBundle,
  signal?: AbortSignal
) {
  return runKeyedSerializedOperation(running, bundle.id, () =>
    withMoveGit(
      target.repo.path,
      async (git) => {
        signal?.throwIfAborted()
        const saved = await git.readRef(moveRef(bundle.id))
        const finished = saved ? await readFinishedMove(git, saved) : null
        if (finished) {
          const same = finished.commit === bundle.commit
          requireMove(same && (await isWorkspaceOf(git, finished.path)), 'changed')
          return finished
        }
        const { state, arrival } = await receiveMoveBundle(git, bundlePath, bundle, saved)
        const root = await moveWorkspaceRoot(target.repo, target.settings)
        await requireMoveSpace([{ path: root, bytes: await readTreeBytes(git, state.files) }])
        const claim = openWorktreeCreatePathClaim()
        try {
          const place = await choosePlace(git, target, state.branch, claim)
          git.beginArrival()
          const arrived = await fillPlace(git, target, state, place)
          const move = { commit: bundle.commit, branch: place.branch, ...arrived }
          await saveFinishedMove(git, bundle.id, move, arrival)
          return move
        } finally {
          claim.release()
        }
      },
      signal
    )
  )
}

function isWorkspaceOf(project: MoveGit, path: string) {
  const common = async (git: MoveGit) =>
    realpath(resolve(git.cwd, await git.run(['rev-parse', '--git-common-dir'])))
  return withMoveGit(path, async (git) => {
    const dir = await git.run(['rev-parse', '--absolute-git-dir'])
    const root = (await git.run(['rev-parse', '--show-prefix'])) === ''
    const shared = await common(git)
    return root && (await realpath(dir)) !== shared && shared === (await common(project))
  }).catch(() => false)
}

async function exists(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

async function listTakenBranches(git: MoveGit) {
  const refs = await git.run(['for-each-ref', '--format=branch %(refname)', 'refs/heads/'])
  // A branch without a first commit has no ref; only its workspace names it.
  const checkedOut = await git.run(['worktree', 'list', '--porcelain'])
  const names = new Map<string, string>()
  const folders = new Set<string>()
  for (const line of `${refs}\n${checkedOut}`.split(/\r?\n/)) {
    if (line.startsWith('branch refs/heads/')) {
      const name = line.slice('branch refs/heads/'.length)
      names.set(foldGitRefNameCase(name), name)
      getBranchAncestorNames(name).forEach((folder) => folders.add(foldGitRefNameCase(folder)))
    }
  }
  return { names, folders }
}

async function choosePlace(
  git: MoveGit,
  { repo, settings, store }: MoveTarget,
  branch: string,
  claim: WorktreeCreatePathClaim
) {
  const pathSettings = getWorktreePathSettings(repo, settings)
  const root = await computeWorkspaceRootAsync(repo.path, pathSettings)
  // The branch keeps its name unless this computer can't store it.
  const name = branch
    .replace(/["<>|]/g, '-')
    .split('/')
    .map((segment) => finishWorktreeBranchSegment(segment, process.platform) || 'branch')
    .join('/')
  const taken = await listTakenBranches(git)
  // Remote branches don't count: the one that moves may be pushed.
  const checkConflict = async (wanted: string) => {
    for (const ancestor of getBranchAncestorNames(wanted)) {
      const blocker = taken.names.get(foldGitRefNameCase(ancestor))
      if (blocker) {
        throw new BranchNamespaceConflictError(wanted, blocker)
      }
    }
    const key = foldGitRefNameCase(wanted)
    return taken.names.has(key) || taken.folders.has(key) ? 'local' : null
  }
  for (let suffix = 1; ; suffix += 1) {
    const candidate = getWorktreeCreateCandidate(name, suffix)
    const { branchName, conflict } = await resolveBranchConflictOrFlatten({
      branchName: candidate,
      configuredBranchName: candidate,
      checkConflict
    })
    if (conflict) {
      continue
    }
    const path = ensurePathWithinWorkspace(
      computeWorktreePath(sanitizeWorktreeName(branchName), repo.path, pathSettings, root),
      root
    )
    if (!isWorktreePathReserved(store, repo, path) && !(await exists(path)) && claim.claim(path)) {
      return { branch: branchName, path }
    }
  }
}

async function fillPlace(
  git: MoveGit,
  { repo, store, settings, baseRef }: MoveTarget,
  state: MoveState,
  { path, branch }: { path: string; branch: string }
) {
  const releaseHold = await holdInFlightWorktreeCreate(repo.id, path)
  try {
    await git.run(['update-ref', '--no-deref', `refs/heads/${branch}`, state.head, ''])
    await mkdir(dirname(path), { recursive: true })
    await addWorktree(repo.path, path, branch, undefined, false, true, {
      checkoutExistingBranch: true,
      noCheckoutGitConfig: git.config
    })
    const { created } = await resolveCreatedWorktree(repo.path, path, branch)
    const plainFiles = await withMoveGit(created.path, async (own) => {
      await createFiles(own, state)
      await publishIndex(own, state, branch)
      return listPlainFiles(own, state)
    })
    const worktreeId = composeWorktreeId(repo.id, created.path)
    store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
      ...buildCreatedWorktreeMeta({
        request: {},
        source: 'runtime',
        repo,
        projectHostSetups: store.getProjectHostSetups(),
        settings,
        createdAt: Date.now(),
        taskFolder: null,
        baseRef,
        branchName: branch,
        checkoutExistingBranch: false,
        pushTarget: undefined,
        sparseDirectories: [],
        sparsePresetId: undefined,
        displayName: {
          requested: undefined,
          kind: 'generated',
          fallback: { requestedName: branch, sanitizedName: basename(path) }
        },
        createdWithAgent: undefined
      }),
      creatorProvenance: { kind: 'host' }
    })
    releaseForgottenWorktreePaths(store, repo, created.path, undefined)
    await store.flushPendingOrThrowAsync({ trackedOnly: true })
    return { path: created.path, plainFiles }
  } finally {
    releaseHold()
  }
}

/** Only ever creates files, so whatever someone else put here stays and fails the comparison. */
async function createFiles(git: MoveGit, state: MoveState) {
  const files = join(git.root, 'files-index')
  await git.run(['read-tree', state.files], { index: files })
  await git.run(['checkout-index', '--all'], { index: files }).catch((cause) => {
    throw new MoveGitError('changed', { cause })
  })
  await git.run(['add', '-A'], { index: files })
  requireMove((await git.run(['write-tree'], { index: files })) === state.files, 'changed')
}

/** Under Git's own lock, so nothing anyone staged or committed here is replaced. */
async function publishIndex(git: MoveGit, state: MoveState, branch: string) {
  const next = join(git.root, 'index')
  await git.run(['read-tree', state.index], { index: next })
  if (state.intent.length) {
    await git.run(
      ['--literal-pathspecs', 'add', '-N', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { index: next, stdin: `${state.intent.join('\0')}\0` }
    )
  }
  const index = join(await git.run(['rev-parse', '--absolute-git-dir']), 'index')
  const lock = `${index}.lock`
  await copyFile(next, lock, constants.COPYFILE_EXCL).catch((cause) => {
    throw new MoveGitError('changed', { cause })
  })
  try {
    requireMove(!(await exists(index)), 'changed')
    requireMove((await git.run(['symbolic-ref', 'HEAD'])) === `refs/heads/${branch}`, 'changed')
    requireMove((await git.run(['rev-parse', 'HEAD'])) === state.head, 'changed')
    await rename(lock, index)
  } catch (error) {
    await rm(lock, { force: true })
    throw error
  }
}

async function listPlainFiles(git: MoveGit, state: MoveState) {
  const setting = ['config', '--type=bool', '--default=true']
  const modes = await git.run([...setting, 'core.filemode'])
  const links = await git.run([...setting, 'core.symlinks'])
  const paths: string[] = []
  await readChanges(git, state.index, state.files, ({ from, to, path }) => {
    const changes = (mode: string) => (from === mode) !== (to === mode)
    if (
      to !== '000000' &&
      ((modes === 'false' && changes('100755')) || (links === 'false' && changes('120000')))
    ) {
      paths.push(path)
    }
  })
  return paths
}
