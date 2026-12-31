import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isCombinedDiffSource } from '#shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import type { OpenFile } from '../types/open-file'
import { translate } from '@/i18n/i18n'

export type EditorTabContentType = Extract<
  Tab['contentType'],
  'editor' | 'diff' | 'conflict-review' | 'check-details' | 'git-graph' | 'pull-request'
>

export function isEditorTabContentType(
  contentType: Tab['contentType']
): contentType is EditorTabContentType {
  return (
    contentType === 'editor' ||
    contentType === 'diff' ||
    contentType === 'conflict-review' ||
    contentType === 'check-details' ||
    contentType === 'git-graph' ||
    contentType === 'pull-request'
  )
}

/** Editor tabs with no file behind them: their path is a synthetic id, never a workspace path. */
export function isVirtualEditorFile(file: Pick<OpenFile, 'mode'>): boolean {
  return file.mode === 'check-details' || file.mode === 'git-graph' || file.mode === 'pull-request'
}

// Why: combined diffs and Conflict Review store a display title in relativePath and the worktree root in filePath.
export function editorRelativePathForCopy(
  file: Pick<OpenFile, 'mode' | 'diffSource' | 'relativePath'>
): string {
  return file.mode === 'conflict-review' ||
    (file.mode === 'diff' && isCombinedDiffSource(file.diffSource))
    ? '.'
    : file.relativePath
}

export function editorTabContentTypeForMode(mode: OpenFile['mode']): EditorTabContentType {
  return mode === 'conflict-review' ||
    mode === 'check-details' ||
    mode === 'git-graph' ||
    mode === 'pull-request' ||
    mode === 'diff'
    ? mode
    : 'editor'
}

export const PULL_REQUEST_TAB_ID_SUFFIX = '::pull-request'

export function pullRequestTabId(worktreeId: string): string {
  return `${worktreeId}${PULL_REQUEST_TAB_ID_SUFFIX}`
}

export function pullRequestTabWorktreeId(entityId: string, fallbackWorktreeId: string): string {
  if (entityId.endsWith(PULL_REQUEST_TAB_ID_SUFFIX)) {
    const owner = entityId.slice(0, -PULL_REQUEST_TAB_ID_SUFFIX.length)
    if (owner) {
      return owner
    }
  }
  return fallbackWorktreeId
}

export function defaultPullRequestTabLabel(): string {
  return translate('pullRequestTab.title', 'Pull Request')
}

// Legacy SSH tabs can be held in the local partition while the repo catalog is unavailable.
export function legacyPullRequestOwnerHost(
  placement?: ExecutionHostId
): ExecutionHostId | undefined {
  return placement === 'local' ? undefined : placement
}

export function buildRestoredPullRequestOpenFile(
  entityId: string,
  ownerWorktreeId: string,
  label: string | undefined,
  executionHostId?: ExecutionHostId
): OpenFile {
  return {
    id: entityId,
    filePath: entityId,
    relativePath: label || defaultPullRequestTabLabel(),
    worktreeId: ownerWorktreeId,
    language: 'plaintext',
    isDirty: false,
    mode: 'pull-request',
    ...(executionHostId ? { sourceControlOwnerHostId: executionHostId } : {})
  }
}

export function buildRestoredPullRequestFrameFile(
  entityId: string,
  workspaceKey: string,
  label: string | undefined,
  executionHostId?: ExecutionHostId
): { owner: string; file: OpenFile; view: { mode: 'pull-request' } } {
  const owner = pullRequestTabWorktreeId(entityId, workspaceKey)
  return {
    owner,
    view: { mode: 'pull-request' },
    file: buildRestoredPullRequestOpenFile(entityId, owner, label, executionHostId)
  }
}
