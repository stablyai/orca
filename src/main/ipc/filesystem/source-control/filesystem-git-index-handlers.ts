import type { GitWorktreeChange } from '../../../../shared/git/paths/git-worktree-change'
import { validateWorktreeChange } from '../../../git/source-control/git-pathspec'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  resolveConflict,
  stageFile,
  unstageFile,
  bulkStageFiles,
  bulkUnstageFiles,
  stageWorktreeChanges
} from '../../../git/source-control/mutations/staging'
import {
  discardChanges,
  bulkDiscardChanges
} from '../../../git/source-control/mutations/discard-changes'
import { discardStagedChanges } from '../../../git/source-control/mutations/discard-staged-changes'
import type { DiscardStagedReceipt } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import {
  getLocalGitOptionsForRegisteredWorktree,
  getLocalRepoForRegisteredWorktree
} from '../../worktrees/local-worktree-runtime-options'
import { getWorktreeSharedLinkPathsAsync } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import { validateGitRelativeFilePath } from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { parseGitStageWorktreeScope } from '../../../../shared/git/paths/git-stage-worktree-scope'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  CONFLICT_RESOLUTIONS,
  type ConflictResolution
} from '../../../../shared/source-control/listing/source-control-entry-actions'

export function registerFilesystemGitIndexHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { store } = context
  ipc.handle(
    'git:stage',
    async (
      _event,
      args: { worktreePath: string; filePath: string; connectionId?: string }
    ): Promise<void> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const filePath = validateGitRelativeFilePath(worktreePath, args.filePath)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      await stageFile(worktreePath, filePath, { ...gitOptions, admissionTier: 'interactive' })
    }
  )

  ipc.handle(
    'git:resolveConflict',
    async (
      _event,
      args: {
        worktreePath: string
        filePath: string
        resolution: ConflictResolution
        connectionId?: string
      }
    ): Promise<void> => {
      if (!CONFLICT_RESOLUTIONS.includes(args.resolution)) {
        throw new Error('Unknown conflict resolution')
      }
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const filePath = validateGitRelativeFilePath(worktreePath, args.filePath)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      await resolveConflict(worktreePath, filePath, args.resolution, {
        ...gitOptions,
        admissionTier: 'interactive'
      })
    }
  )

  ipc.handle(
    'git:unstage',
    async (
      _event,
      args: { worktreePath: string; filePath: string; connectionId?: string }
    ): Promise<void> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const filePath = validateGitRelativeFilePath(worktreePath, args.filePath)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      await unstageFile(worktreePath, filePath, { ...gitOptions, admissionTier: 'interactive' })
    }
  )

  ipc.handle(
    'git:discard',
    async (
      _event,
      args: { worktreePath: string; filePath: GitWorktreeChange; connectionId?: string }
    ): Promise<void> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      const filePath = validateWorktreeChange(args.filePath, worktreePath, gitOptions, (path) =>
        validateGitRelativeFilePath(worktreePath, path)
      )
      await discardChanges(worktreePath, filePath, { ...gitOptions, admissionTier: 'interactive' })
    }
  )

  ipc.handle(
    'git:bulkDiscard',
    async (
      _event,
      args: {
        worktreePath: string
        filePaths: GitWorktreeChange[]
        connectionId?: string
        stagedPaths?: string[]
      }
    ): Promise<void | DiscardStagedReceipt> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      const { stagedPaths } = args
      const validate = (path: string) => validateGitRelativeFilePath(worktreePath, path)
      if (stagedPaths) {
        const validatedPaths = stagedPaths.map(validate)
        const { keptWorktreePaths } = await discardStagedChanges(worktreePath, validatedPaths, {
          ...gitOptions,
          admissionTier: 'interactive'
        })
        // Validated paths use native separators; report the renderer's own paths back.
        const kept = new Set(keptWorktreePaths)
        return {
          keptWorktreePaths: stagedPaths.filter((_, index) => kept.has(validatedPaths[index])),
          discardedStaged: true
        }
      }
      const targets = args.filePaths.map((target) =>
        validateWorktreeChange(target, worktreePath, gitOptions, validate)
      )
      await bulkDiscardChanges(worktreePath, targets, {
        ...gitOptions,
        admissionTier: 'interactive'
      })
    }
  )

  ipc.handle(
    'git:bulkStage',
    async (
      _event,
      args: {
        worktreePath: string
        filePaths: GitWorktreeChange[]
        connectionId?: string
        scope?: unknown
      }
    ): Promise<void> => {
      const scope = parseGitStageWorktreeScope(args.scope)
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      const filePaths = args.filePaths.map((target) =>
        validateWorktreeChange(target, worktreePath, gitOptions, (path) =>
          validateGitRelativeFilePath(worktreePath, path)
        )
      )
      if (scope) {
        const repo = getLocalRepoForRegisteredWorktree(store, args.worktreePath, worktreePath)
        await stageWorktreeChanges(worktreePath, scope, {
          ...gitOptions,
          admissionTier: 'interactive',
          sharedLinkPaths: repo ? await getWorktreeSharedLinkPathsAsync(repo) : []
        })
        return
      }
      await bulkStageFiles(worktreePath, filePaths, {
        ...gitOptions,
        admissionTier: 'interactive'
      })
    }
  )

  ipc.handle(
    'git:bulkUnstage',
    async (
      _event,
      args: { worktreePath: string; filePaths: string[]; connectionId?: string }
    ): Promise<void> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const filePaths = args.filePaths.map((p) => validateGitRelativeFilePath(worktreePath, p))
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      await bulkUnstageFiles(worktreePath, filePaths, {
        ...gitOptions,
        admissionTier: 'interactive'
      })
    }
  )
}
