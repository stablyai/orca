import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import type { useNativeChatImageFrame } from '../images/native-chat-image-original'
import type { DialogContent } from '@/components/ui/dialog'
import type { NativeChatMediaNote, NativeChatNotesSource } from './native-chat-media-notes'

export type NativeChatMediaViewerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  src: string | null
  validatedSrc?: string
  /** View-only while the saved original is unavailable or still decoding. */
  validatedPreviewSrc?: string
  /** Last full original while its own file is being reread. Only existing notes can use it. */
  refreshingSrc?: string
  /** Stable across rereads, distinct across image owners. */
  imageKey?: string
  imageFailed?: boolean
  onRetryImage?: () => void
  onImageRejected?: () => void
  title: string
  source: NativeChatNotesSource
  opener: React.RefObject<Element | null>
  initialNotes?: readonly NativeChatMediaNote[]
  offset?: number
  fallback?: React.ReactNode
  annotatable?: boolean
  annotateHidden?: boolean
  startAnnotating?: boolean
  onInteractOutside?: React.ComponentProps<typeof DialogContent>['onInteractOutside']
  /** Runs before the viewer's own close focus handling; preventDefault to skip it. */
  onCloseAutoFocus?: (event: Event) => void
  /** Receives the guarded close, for dock actions that must run after notes are handed off. */
  closeThenRef?: React.RefObject<((then: () => void) => void) | null>
  /** Extra controls at the end of the dock, after the file actions (Markdown image actions). */
  toolbarActions?: React.ReactNode
  copySrc?: string
  onPrevious?: (() => void) | null
  position?: { index: number; count: number }
  onNext?: (() => void) | null
  /** A video: played under its frame, with each note on the frame it was made on. */
  kind?: 'image' | 'video'
  videoTab?: {
    worktreeId: string
    filePath: string
    owner: EditorTabViewStateOwner
    player: HTMLMediaElement
    onDraft: (notes: readonly NativeChatMediaNote[]) => void
  }
  /** A video opened from a link: its editor tab, reached through Close so no note is dropped. */
  onOpenInEditor?: () => void
}

export type ViewerActions = {
  focusMedia: () => void
  close: () => Promise<void>
  onEscapeKeyDown: (event: KeyboardEvent) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}

export type ViewerBodyProps = NativeChatMediaViewerProps & {
  actionsRef: React.RefObject<ViewerActions | null>
  picture: ReturnType<typeof useNativeChatImageFrame>
  frozenDockTop: number | null
  onFreezeDockTop: (top: number | null) => void
}
