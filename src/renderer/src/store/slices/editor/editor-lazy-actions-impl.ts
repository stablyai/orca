import { createCheckRunDetailsActions } from './checks/check-run-details-actions'
import { createGitRemotePushPull } from './git/git-remote-push-pull'
import { createGitRemoteSync } from './git/git-remote-sync'
import { createMarkdownLinkAction } from './markdown/markdown-link-action'
import { createPluginNewFileActions } from './opening/untitled-file-creation'
import type { EditorGet, EditorSet } from './types/editor-set-get'
import type { EditorSlice } from './types/editor-slice'

export type EditorLazyActions = Pick<
  EditorSlice,
  | 'openNewPluginFileInActiveWorkspace'
  | 'openBlankFileInActiveWorkspace'
  | 'activateMarkdownLink'
  | 'openCheckRunDetails'
  | 'patchOpenCheckRunDetails'
  | 'reloadOpenCheckRunDetailsTab'
  | 'pushBranch'
  | 'pullBranch'
  | 'fastForwardBranch'
  | 'syncBranch'
  | 'rebaseFromBase'
  | 'fetchBranch'
>

export function createEditorLazyActions(set: EditorSet, get: EditorGet): EditorLazyActions {
  return {
    ...createPluginNewFileActions(set, get),
    ...createMarkdownLinkAction(set, get),
    ...createCheckRunDetailsActions(set, get),
    ...createGitRemotePushPull(set, get),
    ...createGitRemoteSync(set, get)
  }
}
