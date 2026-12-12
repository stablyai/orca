import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '../types/open-file'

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

export function buildRestoredPullRequestOpenFile(
  entityId: string,
  ownerWorktreeId: string,
  label: string | undefined
): OpenFile {
  return {
    id: entityId,
    filePath: entityId,
    relativePath: label || 'Pull Request',
    worktreeId: ownerWorktreeId,
    language: 'plaintext',
    isDirty: false,
    mode: 'pull-request'
  }
}
