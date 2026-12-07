import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { filePreviewForPath } from '../../../../../../../shared/file-preview/file-preview-kind'
import { openNativeChatVideoNotes } from './native-chat-video-notes-request'

/** How a chat link to a video opens: in the notes viewer when the file is provably on this
 *  computer; otherwise as before (the editor), with the reason said once. Not a video: null. */
export type NativeChatVideoLinkRoute = 'notes' | 'not-local' | null

export function nativeChatVideoLinkRoute(
  state: WorktreeRuntimeOwnerState,
  link: { absolutePath: string; worktreeId: string; runtimeEnvironmentId: string | null },
  webClient: boolean = isWebClientLocation()
): NativeChatVideoLinkRoute {
  if (filePreviewForPath(link.absolutePath)?.kind !== 'video') {
    return null
  }
  // Only a workspace whose owner is known to be this computer: an SSH host, a paired server, or an
  // owner not yet known keeps the editor route, which knows how to reach the file there.
  const local =
    !webClient &&
    link.runtimeEnvironmentId === null &&
    getKnownExecutionHostIdForWorktree(state, link.worktreeId) === 'local'
  return local ? 'notes' : 'not-local'
}

let notLocalExplained = false

/** Opens a chat's video link: the notes viewer for a video on this computer, else `openInEditor`
 *  (said once per session why notes aren't offered). False when the link isn't to a video. */
export function openNativeChatVideoLink(args: {
  route: NativeChatVideoLinkRoute
  absolutePath: string
  anchor: HTMLElement
  openInEditor: () => void
}): boolean {
  const root =
    args.route === 'notes' ? args.anchor.closest<HTMLElement>('[data-native-chat-root]') : null
  if (args.route === 'notes' && root) {
    openNativeChatVideoNotes({
      path: args.absolutePath,
      title: basename(args.absolutePath),
      root,
      opener: args.anchor,
      openInEditor: args.openInEditor
    })
    return true
  }
  if (args.route === null) {
    return false
  }
  args.openInEditor()
  if (args.route === 'not-local' && !notLocalExplained) {
    notLocalExplained = true
    toast.message(
      translate(
        'components.native-chat.notes.videoNotLocal',
        'Notes on video frames work for videos on this computer.'
      )
    )
  }
  return true
}
