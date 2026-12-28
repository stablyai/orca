import { basename } from '@/lib/path'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { filePreviewForPath } from '../../../../../../../shared/file-preview/file-preview-kind'
import { isChatAttachmentStorePath } from '../../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { openNativeChatVideoNotes } from './native-chat-video-notes-request'

/** Whether a chat link to a video opens in the notes viewer: only in the desktop app, for a video
 *  that is provably in a workspace on this computer and not in the chat's attachment store. */
export function canOpenNativeChatVideoNotes(
  state: WorktreeRuntimeOwnerState,
  link: { absolutePath: string; worktreeId: string; runtimeEnvironmentId: string | null },
  webClient: boolean = isWebClientLocation()
): boolean {
  if (
    filePreviewForPath(link.absolutePath)?.kind !== 'video' ||
    webClient ||
    isChatAttachmentStorePath(link.absolutePath)
  ) {
    return false
  }
  // Only a workspace whose owner is known to be this computer: an SSH host, a paired server, or an
  // owner not yet known keeps the editor route, which knows how to reach the file there.
  return (
    link.runtimeEnvironmentId === null &&
    getKnownExecutionHostIdForWorktree(state, link.worktreeId) === 'local'
  )
}

/** The link popover's Open on a local video goes where a click goes: the notes viewer. */
export function withVideoPrimary<T extends { primary: { run: () => void } }>(
  actions: T,
  opensInVideoNotes: boolean,
  openVideo: () => boolean
): T {
  if (!opensInVideoNotes) {
    return actions
  }
  const run = (): void => {
    if (!openVideo()) {
      actions.primary.run()
    }
  }
  return { ...actions, primary: { ...actions.primary, run } }
}

/** The chat a link is in, found when the link is clicked: the popover's Open may run after the
 *  link's row has left the transcript, when the link no longer finds it. */
export function nativeChatLinkRoot(anchor: HTMLElement): HTMLElement | null {
  return anchor.closest<HTMLElement>('[data-native-chat-root]')
}

/** Opens a chat's local video link in the notes viewer. False when the chat root is missing. */
export function openNativeChatVideoLink(args: {
  absolutePath: string
  /** The chat the link was clicked in (`nativeChatLinkRoot`, read at the click). */
  root: HTMLElement | null
  anchor: HTMLElement
  openInEditor: () => void
}): boolean {
  const { root } = args
  if (!root) {
    return false
  }
  openNativeChatVideoNotes({
    path: args.absolutePath,
    title: basename(args.absolutePath),
    root,
    opener: args.anchor,
    openInEditor: args.openInEditor
  })
  return true
}
