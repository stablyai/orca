import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { captureEditorOpenLinkIntent } from '@/store/slices/editor/tabs/editor-open-target-group'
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
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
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
  const owner = findWorkspaceFileRoute(state, executionHostId, filePath)
  const worktree = state.getKnownWorktreeById(owner?.worktreeId ?? deps.worktreeId, executionHostId)
  const relativePath = getRelativePathInsideRoot(filePath, worktree?.path ?? null)
  if (
    !worktree ||
    !relativePath ||
    isFloatingWorkspaceId(worktree.id) ||
    parseWorkspaceKey(worktree.id)?.type === 'folder'
  ) {
    return null
  }
  const comparisonPath = normalizeRuntimePathForComparison(filePath)
  const matchesPath = (path: string | undefined): boolean =>
    path !== undefined &&
    normalizeRuntimePathForComparison(joinPath(worktree.path, path)) === comparisonPath
  const gitContext = { ...context, worktreeId: worktree.id, worktreePath: worktree.path }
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
    const revealOwner = (): void => {
      const current = useAppStore.getState()
      if (
        current.activeWorktreeId !== worktree.id ||
        (current.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) !== executionHostId
      ) {
        activateAndRevealWorkspace(worktree.id, { providesInitialSurface: true, executionHostId })
      }
    }
    const options = {
      linkIntent: captureEditorOpenLinkIntent(
        useAppStore.getState(),
        deps.worktreeId,
        deps.sourceTabId
      ),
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
      const destinationEntries = status.entries.filter((entry) => matchesPath(entry.path))
      const entries = destinationEntries.length
        ? destinationEntries
        : status.entries.filter((entry) => entry.status === 'renamed' && matchesPath(entry.oldPath))
      const entry = entries.find((candidate) => candidate.area !== 'staged') ?? entries[0]
      const current = useAppStore.getState()
      if (entry) {
        revealOwner()
        const language = detectLanguage(entry.path)
        if (entry.conflictKind && entry.conflictStatus) {
          if (entry.conflictStatus === 'unresolved') {
            current.trackConflictPath(worktree.id, entry.path, entry.conflictKind)
          }
          current.openConflictFile(worktree.id, worktree.path, entry, language, options)
        } else {
          current.openDiff(
            worktree.id,
            joinPath(worktree.path, entry.path),
            entry.path,
            language,
            entry.area === 'staged',
            {
              ...options,
              ...(entry.area === 'staged' && entry.status === 'renamed'
                ? { oldPath: entry.oldPath }
                : {})
            }
          )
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
        const branchEntry =
          compare.entries.find((candidate) => matchesPath(candidate.path)) ??
          compare.entries.find(
            (candidate) => candidate.status === 'renamed' && matchesPath(candidate.oldPath)
          )
        if (compare.summary.status === 'ready' && branchEntry) {
          revealOwner()
          useAppStore
            .getState()
            .openBranchDiff(
              worktree.id,
              worktree.path,
              branchEntry,
              compare.summary,
              detectLanguage(branchEntry.path),
              options
            )
          return
        }
      }
      revealOwner()
      useAppStore
        .getState()
        .openDiff(worktree.id, filePath, relativePath, detectLanguage(relativePath), false, options)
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
