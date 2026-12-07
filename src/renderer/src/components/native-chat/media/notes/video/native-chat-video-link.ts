import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { filePreviewForPath } from '../../../../../../../shared/file-preview/file-preview-kind'
import { openNativeChatVideoNotes } from './native-chat-video-notes-request'

/** How a chat link to a video opens: in the notes viewer when the file is provably on this
 *  computer; otherwise as before (the editor), with the reason said once: 'web' in the web client,
 *  'not-local' for a workspace elsewhere. Not a video: null. */
export type NativeChatVideoLinkRoute = 'notes' | 'not-local' | 'web' | null

export function nativeChatVideoLinkRoute(
  state: WorktreeRuntimeOwnerState,
  link: { absolutePath: string; worktreeId: string; runtimeEnvironmentId: string | null },
  webClient: boolean = isWebClientLocation()
): NativeChatVideoLinkRoute {
  if (!isNativeChatVideoPath(link.absolutePath)) {
    return null
  }
  if (webClient) {
    return 'web'
  }
  // Only a workspace whose owner is known to be this computer: an SSH host, a paired server, or an
  // owner not yet known keeps the editor route, which knows how to reach the file there.
  const local =
    link.runtimeEnvironmentId === null &&
    getKnownExecutionHostIdForWorktree(state, link.worktreeId) === 'local'
  return local ? 'notes' : 'not-local'
}

export function isNativeChatVideoPath(path: string): boolean {
  return filePreviewForPath(path)?.kind === 'video'
}

/** Why a video opened somewhere notes can't be made on its frames. */
export type NativeChatVideoNotesUnavailable = 'not-local' | 'web' | 'attached'

/** The reason, in words that hold where they are read (the web client has no "this computer"). */
export function nativeChatVideoNotesUnavailableText(
  reason: NativeChatVideoNotesUnavailable
): string {
  switch (reason) {
    case 'web':
      return translate(
        'components.native-chat.notes.videoNeedsDesktop',
        'Notes on video frames work in the desktop app.'
      )
    case 'attached':
      return translate(
        'components.native-chat.notes.videoAttached',
        'To add notes on a video’s frames, open it from a link in a reply.'
      )
    case 'not-local':
      return translate(
        'components.native-chat.notes.videoNotLocal',
        'Notes on video frames work for videos in workspaces on this computer, not on SSH hosts or paired servers.'
      )
  }
}

const explained = new Set<NativeChatVideoNotesUnavailable>()

/** Says why this video opens without notes: once per session for each reason, or every time when
 *  `everyTime` (a click that does nothing else). */
export function explainNativeChatVideoNotesUnavailable(
  reason: NativeChatVideoNotesUnavailable,
  everyTime = false
): void {
  if (explained.has(reason) && !everyTime) {
    return
  }
  explained.add(reason)
  toast.message(nativeChatVideoNotesUnavailableText(reason))
}

export function resetNativeChatVideoNotesExplainedForTests(): void {
  explained.clear()
}

/** The link popover's Open on a video goes where a click goes: the notes viewer for a video on
 *  this computer, or the editor with the reason notes aren't offered. */
export function withVideoPrimary<T extends { primary: { run: () => void } }>(
  actions: T,
  videoRoute: NativeChatVideoLinkRoute,
  openVideo: () => boolean
): T {
  if (videoRoute === null) {
    return actions
  }
  const run = (): void => {
    if (!openVideo()) {
      actions.primary.run()
    }
  }
  return { ...actions, primary: { ...actions.primary, run } }
}

/** Opens a chat's video link, from a click or the link popover's Open:the notes viewer for a video
 *  on this computer, else `openInEditor`, saying (once per session) why notes aren't offered. False
 *  when the link isn't to a video. */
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
  if (args.route !== 'notes') {
    explainNativeChatVideoNotesUnavailable(args.route)
  }
  return true
}
