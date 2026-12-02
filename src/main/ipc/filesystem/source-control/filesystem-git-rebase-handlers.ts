import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  ContinueRebaseAction,
  ContinueRebaseRequest,
  ContinueRebaseResult
} from '../../../../shared/git/status/git-status-types'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readRebaseAutoStash } from '../../../git/source-control/mutations/git-conflict-operation'
import { continueRebase } from '../../../git/source-control/mutations/rebase-continue'
import { getStackCommitEditability } from '../../../git/source-control/mutations/stack-commit-editability'
import { rewriteStackCommitFile } from '../../../git/source-control/mutations/stack-commit-file-rewrite'
import type {
  StackCommitEditability,
  StackCommitEditTarget,
  StackCommitFileRewriteRequest,
  StackCommitFileRewriteResult
} from '../../../../shared/git/history/stack-commit-edit-types'
import { validateStackCommitFilePath } from '../../../../shared/git/history/stack-commit-file-path'
import { validateFullGitObjectId } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'

export function registerFilesystemGitRebaseHandlers(
  { store }: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'git:continueRebase',
    async (
      _event,
      args: {
        worktreePath: string
        connectionId?: string
        action?: ContinueRebaseAction
      } & ContinueRebaseRequest
    ): Promise<ContinueRebaseResult> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      if (args.action === 'inspect') {
        // An automatic read: a stopped WSL distro rejects here and Continue stays disabled.
        return readWorktreeGitUnlessWslStopped(store, args.worktreePath, false, (path, options) =>
          continueRebase(path, 'inspect', { ...options, admissionTier: 'interactive' })
        )
      }
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      return continueRebase(worktreePath, 'continue', {
        ...gitOptions,
        admissionTier: 'interactive',
        expected: args.expected
      })
    }
  )

  ipc.handle(
    'git:rebaseAutoStash',
    async (_event, args: { worktreePath: string; connectionId?: string }): Promise<boolean> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      // An automatic probe: a stopped WSL distro rejects here and the renderer treats it as off.
      return readWorktreeGitUnlessWslStopped(store, args.worktreePath, false, readRebaseAutoStash)
    }
  )

  ipc.handle(
    'git:stackCommitEditability',
    async (
      _event,
      args: { worktreePath: string; connectionId?: string } & StackCommitEditTarget
    ): Promise<StackCommitEditability> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const target = stackCommitEditTarget(args)
      // An automatic read: a stopped WSL distro rejects here and the diff stays read-only.
      return readWorktreeGitUnlessWslStopped(store, args.worktreePath, false, (path, options) =>
        getStackCommitEditability(path, target, { ...options, admissionTier: 'interactive' })
      )
    }
  )

  ipc.handle(
    'git:rewriteStackCommitFile',
    async (
      _event,
      args: { worktreePath: string; connectionId?: string } & StackCommitFileRewriteRequest
    ): Promise<StackCommitFileRewriteResult> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      if (typeof args.content !== 'string') {
        throw new Error('Missing file content.')
      }
      const target = stackCommitEditTarget(args)
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      return rewriteStackCommitFile(
        worktreePath,
        { ...target, content: args.content },
        {
          ...getLocalGitOptionsForRegisteredWorktree(store, args.worktreePath, worktreePath),
          admissionTier: 'interactive'
        }
      )
    }
  )
}

function stackCommitEditTarget(args: StackCommitEditTarget): StackCommitEditTarget {
  return {
    commitOid: validateFullGitObjectId(args.commitOid, 'commitOid'),
    filePath: validateStackCommitFilePath(args.filePath),
    baseOid: args.baseOid ? validateFullGitObjectId(args.baseOid, 'baseOid') : null
  }
}
