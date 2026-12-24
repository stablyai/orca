import type { EditorGet, EditorSet } from './types/editor-set-get'
import { createGitRemotePushPull } from './git/git-remote-push-pull'
import { createGitRemoteSync } from './git/git-remote-sync'
import { createMarkdownLinkAction } from './markdown/markdown-link-action'

// Promise-only editor actions; create-editor-slice.ts loads this chunk on first call instead of at boot.
export function createEditorAsyncActions(set: EditorSet, get: EditorGet) {
  return {
    ...createGitRemotePushPull(set, get),
    ...createGitRemoteSync(set, get),
    ...createMarkdownLinkAction(set, get)
  }
}
