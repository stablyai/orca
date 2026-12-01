import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getRelativePathInsideRoot } from '@/lib/path'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { useAppStore } from '@/store'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { getRuntimeGitBranchCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import { getRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  isMissingRuntimePathError,
  statRuntimePath
} from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { LinkAction } from '@/components/link-actions/link-action-request'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { terminalFileSourceHost } from './terminal-worktree-path-link'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import type { TerminalFileLinkActionDeps } from './terminal-file-link-actions'

export function fileLinkDiffAction(
  filePath: string,
  context: TerminalFileContext,
  deps: TerminalFileLinkActionDeps
): Pick<LinkAction, 'run' | 'isAvailable'> | null {
  if (!context.sourceHostResolved) {
    return null
  }
  const state = useAppStore.getState()
  const executionHostId = terminalFileSourceHost(state, context)
  if (!executionHostId) {
    return null
  }
  const worktree = state.getKnownWorktreeById(deps.worktreeId, executionHostId)
  const relativePath = getRelativePathInsideRoot(filePath, worktree?.path ?? null)
  if (!worktree || !relativePath) {
    return null
  }
  const gitContext = { ...context, worktreePath: worktree.path }
  const isAvailable = async (): Promise<boolean> => {
    try {
      return !(await statRuntimePath(gitContext, filePath)).isDirectory
    } catch (error) {
      // Deleted files can still have working-tree or branch diffs.
      return isMissingRuntimePathError(error)
    }
  }
  const run = async (): Promise<void> => {
    const isCurrentRequest = beginLinkOpenRequest()
    const options = {
      executionHostId,
      runtimeEnvironmentId: runtimeTargetEnvironmentId(context.target),
      preview: false
    }
    try {
      // Read Git rather than stat: deleted files still have a diff.
      const status = await getRuntimeGitStatus(gitContext, { includeLineStats: false })
      if (!isCurrentRequest()) {
        return
      }
      const entries = status.entries.filter((entry) => entry.path === relativePath)
      const entry = entries.find((candidate) => candidate.area !== 'staged') ?? entries[0]
      const current = useAppStore.getState()
      const language = detectLanguage(relativePath)
      if (entry) {
        if (entry.conflictKind && entry.conflictStatus) {
          if (entry.conflictStatus === 'unresolved') {
            current.trackConflictPath(worktree.id, entry.path, entry.conflictKind)
          }
          current.openConflictFile(worktree.id, worktree.path, entry, language, options)
        } else {
          current.openDiff(worktree.id, filePath, entry.path, language, entry.area === 'staged', {
            ...options,
            ...(entry.area === 'staged' && entry.status === 'renamed'
              ? { oldPath: entry.oldPath }
              : {})
          })
        }
        return
      }
      const baseRef =
        current.gitBranchCompareSummaryByWorktree[worktree.id]?.baseRef ||
        worktree.baseRef ||
        (await getRuntimeRepoBaseRefDefault(executionHostId, worktree.repoId)).defaultBaseRef
      if (!isCurrentRequest()) {
        return
      }
      if (baseRef) {
        const compare = await getRuntimeGitBranchCompare(gitContext, baseRef)
        if (!isCurrentRequest()) {
          return
        }
        const branchEntry = compare.entries.find((candidate) => candidate.path === relativePath)
        if (compare.summary.status === 'ready' && branchEntry) {
          useAppStore
            .getState()
            .openBranchDiff(
              worktree.id,
              worktree.path,
              branchEntry,
              compare.summary,
              language,
              options
            )
          return
        }
      }
      useAppStore.getState().openDiff(worktree.id, filePath, relativePath, language, false, options)
    } catch (error) {
      if (!isCurrentRequest()) {
        return
      }
      toast.error(translate('fileLinks.openDiffFailed', 'Could not open file diff'), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return { run, isAvailable }
}
