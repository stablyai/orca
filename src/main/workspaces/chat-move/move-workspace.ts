import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { Repo } from '#shared/repository/repo-types'
import { windowsDriveSeparatorKey } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { composeWorktreeId } from '#shared/worktree/id'
import { withCheckoutLock } from '../../git/worktrees/checkout/branch-switch'
import { addWorktree } from '../../git/worktrees/creation/worktree-add'
import { hostWorktreeTargetForRepo } from '../../persistence/host-qualified-worktree-meta'
import type { Store } from '../../persistence/loading-store/store'
import {
  computeWorktreePath,
  getWorktreePathSettings,
  sanitizeWorktreeName
} from '../paths/worktree-logic'
import type { WorktreePathSettings } from '../paths/worktree-path-settings'
import { receiveMoveBundle, saveMoveState, type MoveBundle } from './move-bundle'
import { requireMove, withMoveGit, type MoveGit } from './move-git'
import { sameMoveState, snapshot, type MoveState } from './move-snapshot'

type Target = {
  repo: Pick<Repo, 'path' | 'id' | 'connectionId' | 'executionHostId' | 'worktreeBasePath'>
  settings: WorktreePathSettings
  store: Pick<Store, 'setWorktreeMeta' | 'removeWorktreeMeta'>
}

type PreviousWorkspace = {
  path: string
  left: MoveState
  hasRunningAgent: () => Promise<boolean>
}

async function chooseWorkspace(git: MoveGit, { repo, settings }: Target, requested: string) {
  const occupied = new Set(
    (await git.run(['for-each-ref', '--format=%(refname)', 'refs/heads/'])).split('\n')
  )
  for (const line of (await git.run(['worktree', 'list', '--porcelain'])).split('\n')) {
    if (line.startsWith('branch ')) {
      occupied.add(line.slice(7))
    }
  }
  const paths = getWorktreePathSettings(repo, settings)
  for (let i = 1; ; i++) {
    const branch = i === 1 ? requested : `${requested}-${i}`
    if (occupied.has(`refs/heads/${branch}`)) {
      continue
    }
    const path = computeWorktreePath(sanitizeWorktreeName(branch), repo.path, paths)
    try {
      await lstat(path)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return { branch, path }
      }
      throw error
    }
  }
}

function metadataTarget(target: Target, path: string) {
  const id = windowsDriveSeparatorKey(composeWorktreeId(target.repo.id, path))
  return hostWorktreeTargetForRepo(id, target.repo)
}

async function createWorkspace(git: MoveGit, target: Target, info: MoveBundle) {
  const { path, branch } = await chooseWorkspace(git, target, info.branch)
  const ref = `refs/heads/${branch}`
  await mkdir(dirname(path), { recursive: true })
  await git.run(['update-ref', '--no-deref', ref, info.head, ''])
  let added = false
  try {
    await addWorktree(git.cwd, path, branch, undefined, false, true, {
      checkoutExistingBranch: true,
      noCheckoutGitConfig: git.config
    })
    added = true
    await withMoveGit(path, async (checkout) => {
      await checkout.run(['read-tree', '-m', '-u', info.files])
      await checkout.run(['read-tree', info.index])
      requireMove(sameMoveState(await snapshot(checkout), { ...info, branch }), 'changed')
    })
    target.store.setWorktreeMeta(metadataTarget(target, path), {
      replaceExisting: true,
      createdAt: Date.now(),
      creatorProvenance: { kind: 'host' }
    })
    return { path, branch, reused: false }
  } catch (error) {
    if (added) {
      await git.run(['worktree', 'remove', '--force', path])
    }
    await git.run(['update-ref', '--no-deref', '-d', ref, info.head])
    throw error
  }
}

async function returnToWorkspace(previous: PreviousWorkspace, info: MoveBundle, common: string) {
  const { path, left, hasRunningAgent } = previous
  const present = await lstat(join(path, '.git')).catch((error) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
  if (!present) {
    return null
  }
  return withCheckoutLock(path, () =>
    withMoveGit(path, async (git) => {
      const dir = await git.run(['rev-parse', '--absolute-git-dir'])
      if ((await commonDirectory(git)) !== common || (await hasRunningAgent())) {
        return null
      }
      const index = join(dir, 'index')
      const lock = `${index}.lock`
      let ownsLock = true
      await copyFile(index, lock, constants.COPYFILE_EXCL)
      try {
        const current = await snapshot(git)
        const arrived = { ...info, branch: left.branch }
        if (!sameMoveState(current, arrived)) {
          if (!sameMoveState(current, left)) {
            return null
          }
          await saveMoveState(git, current)
          await git.run(['read-tree', info.index], { index: lock })
          if (await hasRunningAgent()) {
            return null
          }
          // Two-tree merge checks for files changed since capture, including untracked obstructions.
          await git.run(['read-tree', '-m', '-u', left.files, info.files], {
            index: join(git.root, 'index')
          })
          await git.run([
            'update-ref',
            '--no-deref',
            `refs/heads/${left.branch}`,
            info.head,
            left.head
          ])
          await rename(lock, index)
          ownsLock = false
          requireMove(sameMoveState(await snapshot(git), arrived), 'changed')
        }
        return { path, branch: left.branch, reused: true }
      } finally {
        if (ownsLock) {
          await rm(lock, { force: true })
        }
      }
    })
  )
}

async function commonDirectory(git: MoveGit) {
  return resolve(git.cwd, await git.run(['rev-parse', '--git-common-dir']))
}

export function prepareMoveWorkspace(
  target: Target,
  bundle: string,
  info: MoveBundle,
  previous?: PreviousWorkspace
) {
  return withMoveGit(target.repo.path, async (git) => {
    await receiveMoveBundle(git, bundle, info)
    if (!previous) {
      const workspace = await createWorkspace(git, target, info)
      const discard = () =>
        withCheckoutLock(workspace.path, () =>
          withMoveGit(workspace.path, async (checkout) => {
            if (!sameMoveState(await snapshot(checkout), { ...info, branch: workspace.branch })) {
              return false
            }
            if (
              await checkout.run(['ls-files', '-z', '--others', '--ignored', '--exclude-standard'])
            ) {
              return false
            }
            return withMoveGit(target.repo.path, async (project) => {
              if ((await commonDirectory(checkout)) !== (await commonDirectory(project))) {
                return false
              }
              await project.run(['worktree', 'remove', '--force', workspace.path])
              await project.run([
                'update-ref',
                '--no-deref',
                '-d',
                `refs/heads/${workspace.branch}`,
                info.head
              ])
              target.store.removeWorktreeMeta(metadataTarget(target, workspace.path))
              return true
            })
          })
        )
      return { workspace, install: async () => workspace, discard }
    }
    return {
      workspace: null,
      install: () =>
        withMoveGit(target.repo.path, async (project) => {
          const reused = await returnToWorkspace(previous, info, await commonDirectory(project))
          return reused ?? createWorkspace(project, target, info)
        })
    }
  })
}
