import { copyFile, lstat, mkdir, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import { resolveBranchConflictOrFlatten } from '../../git/refs/resolution/branch-namespace-conflict'
import { getBranchConflictKind } from '../../git/refs/resolution/repo-branch-conflict'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { hostWorktreeTargetForRepo } from '../../persistence/host-qualified-worktree-meta'
import type { Store } from '../../persistence/loading-store/store'
import { resolveCreatedWorktree } from '../creation/created-worktree-reconciliation'
import { isWorktreePathReserved } from '../creation/reserved-worktree-path'
import {
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../creation/worktree-create-candidates'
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
import {
  moveRef,
  readMovePlace,
  readMoveSnapshot,
  saveMovePlace,
  type MoveBundle,
  type MovePlace
} from './move-record'
import { readChanges, type MoveState } from './move-snapshot'

type MoveTarget = {
  repo: Repo
  settings: WorktreePathSettings
  /** The branch this work is compared with, as in any other new workspace. */
  baseRef: string
  store: Store
}

const metaTarget = ({ repo }: MoveTarget, path: string) =>
  hostWorktreeTargetForRepo(composeWorktreeId(repo.id, path), repo)

const running = new Map<string, Promise<void>>()

function withMove<T>({ repo }: MoveTarget, id: string, run: (git: MoveGit) => Promise<T>) {
  return runKeyedSerializedOperation(running, id, () => withMoveGit(repo.path, run))
}

/** Always a new workspace. Repeating it with the same bundle finishes or returns the same one. */
export function createMoveWorkspace(target: MoveTarget, bundlePath: string, bundle: MoveBundle) {
  return withMove(target, bundle.id, async (git) => {
    const saved = await git.readRef(moveRef(bundle.id))
    let place = saved ? await readMovePlace(git, saved) : null
    requireMove(!saved || (place?.commit ?? saved) === bundle.commit, 'changed')
    if (place?.done) {
      requireMove(await exists(join(place.path, '.git')), 'changed')
      return place
    }
    if (!saved) {
      await receiveMoveBundle(git, bundlePath, bundle)
    }
    const state = await readMoveSnapshot(git, bundle.commit)
    const claim = openWorktreeCreatePathClaim()
    try {
      let record = saved
      if (place) {
        requireMove(claim.claim(place.path), 'changed')
        await clearHalfAdded(git, place.path)
      } else {
        const chosen = await choosePlace(target, state.branch, claim)
        place = { commit: bundle.commit, head: state.head, ...chosen }
        record = await saveMovePlace(git, bundle.id, place, bundle.commit)
      }
      return await finishWorkspace(git, target, bundle.id, state, place, record)
    } finally {
      claim.release()
    }
  })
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

async function choosePlace(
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
  for (let suffix = 1; suffix <= WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS; suffix += 1) {
    const candidate = getWorktreeCreateCandidate(name, suffix)
    const { branchName, conflict } = await resolveBranchConflictOrFlatten({
      branchName: candidate,
      configuredBranchName: candidate,
      checkConflict: (wanted) => getBranchConflictKind(repo.path, wanted)
    })
    // A pushed branch is expected on the remote.
    if (conflict === 'local') {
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
  throw new MoveGitError('invalid')
}

/** A stop inside `git worktree add` leaves it locked, with at most a .git file in the folder. */
async function clearHalfAdded(git: MoveGit, path: string) {
  if (await exists(path)) {
    if ((await readdir(path)).some((name) => name !== '.git')) {
      return
    }
    await rm(join(path, '.git'), { force: true })
    await rmdir(path)
  }
  await git.run(['worktree', 'unlock', path]).catch(() => {})
  await git.run(['worktree', 'remove', path]).catch(() => {})
}

const branchMark = (id: string) => `chat move ${id}`

/** The branch log tells this move's branch from one a person made with the same name. */
async function ownsBranch(git: MoveGit, id: string, { branch, head }: MovePlace) {
  const ref = `refs/heads/${branch}`
  if ((await git.readRef(ref)) !== head) {
    return false
  }
  const log = ['log', '-g', '-1', '--no-show-signature', '--format=%gs', ref, '--']
  return (await git.run(log)) === branchMark(id)
}

async function claimBranch(git: MoveGit, id: string, place: MovePlace) {
  const ref = `refs/heads/${place.branch}`
  if (await git.readRef(ref)) {
    requireMove(await ownsBranch(git, id, place), 'changed')
  } else {
    const create = ['update-ref', '--no-deref', '--create-reflog', '-m', branchMark(id)]
    await git.run([...create, ref, place.head, ''])
  }
}

async function finishWorkspace(
  git: MoveGit,
  target: MoveTarget,
  id: string,
  state: MoveState,
  place: MovePlace,
  record: string
) {
  const { repo, store, settings, baseRef } = target
  const { path, branch } = place
  const releaseHold = await holdInFlightWorktreeCreate(repo.id, path)
  try {
    await claimBranch(git, id, place)
    if (!(await exists(path))) {
      await mkdir(dirname(path), { recursive: true })
      await addWorktree(repo.path, path, branch, undefined, false, true, {
        checkoutExistingBranch: true,
        noCheckoutGitConfig: git.config
      })
    }
    const { created } = await resolveCreatedWorktree(repo.path, path, branch)
    requireMove(
      created.head === state.head &&
        areWorktreePathsEqual(await realpath(created.path), await realpath(path)),
      'changed'
    )
    const plainFiles = await withMoveGit(created.path, (checkout) => fillWorkspace(checkout, state))
    store.setWorktreeMeta(metaTarget(target, created.path), {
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
    const done = { ...place, path: created.path, plainFiles, done: true }
    await saveMovePlace(git, id, done, record)
    return done
  } finally {
    releaseHold()
  }
}

/** Only ever creates files, so whatever someone else put here stays and fails the comparison. */
async function fillWorkspace(git: MoveGit, state: MoveState) {
  const files = join(git.root, 'files-index')
  await git.run(['read-tree', state.files], { index: files })
  await git.run(['update-index', '-q', '--refresh'], { index: files })
  await git.run(['checkout-index', '--all'], { index: files }).catch((cause) => {
    throw new MoveGitError('changed', { cause })
  })
  await git.run(['add', '-A'], { index: files })
  requireMove((await git.run(['write-tree'], { index: files })) === state.files, 'changed')

  const dir = await git.run(['rev-parse', '--absolute-git-dir'])
  const index = join(dir, 'index')
  if (await exists(index)) {
    const copy = join(git.root, 'index')
    await copyFile(index, copy)
    requireMove((await git.run(['write-tree'], { index: copy })) === state.index, 'changed')
  } else {
    // A private name and one rename: a stop here never leaves Git's index.lock behind.
    const next = join(dir, basename(git.root))
    await git.run(['read-tree', state.index], { index: next })
    if (state.intent.length) {
      await git.run(
        ['--literal-pathspecs', 'add', '-N', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'],
        { index: next, stdin: `${state.intent.join('\0')}\0` }
      )
    }
    await rename(next, index)
  }
  return listPlainFiles(git, state)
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

/** False when someone may have used the workspace or Git won't remove it; then it stays. */
export function discardMoveWorkspace(target: MoveTarget, id: string) {
  return withMove(target, id, async (git) => {
    const saved = await git.readRef(moveRef(id))
    if (!saved) {
      return true
    }
    const place = await readMovePlace(git, saved)
    if (place) {
      const { path, branch } = place
      if ((await exists(path)) && !(await withMoveGit(path, (own) => isUnused(own, place)))) {
        return false
      }
      // Never --force: Git keeps a workspace with changed or new files.
      await git.run(['worktree', 'remove', path]).catch(() => {})
      if (await exists(path)) {
        return false
      }
      target.store.removeWorktreeMeta(metaTarget(target, path))
      if (await ownsBranch(git, id, place)) {
        // Git keeps a branch whose commits are nowhere else.
        await git.run(['branch', '-d', branch]).catch(() => {})
      }
    }
    await git.run(['update-ref', '--no-deref', '-d', moveRef(id), saved])
    return true
  })
}

/** Git's own check on removal leaves out ignored files and new commits. */
async function isUnused(git: MoveGit, { branch, head }: MovePlace) {
  let unused =
    (await git.run(['symbolic-ref', 'HEAD'])) === `refs/heads/${branch}` &&
    (await git.run(['rev-parse', 'HEAD'])) === head
  await git.records(['ls-files', '-z', '--others', '--ignored', '--exclude-standard'], () => {
    unused = false
    return true
  })
  return unused
}
