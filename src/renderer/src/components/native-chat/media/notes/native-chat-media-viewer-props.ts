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
  onImageRejected?: (reason: 'inspection' | 'decode') => void
  title: string
  source: NativeChatNotesSource
  opener: React.RefObject<Element | null>
  initialNotes?: readonly NativeChatMediaNote[]
  offset?: number
  fallback?: React.ReactNode
  /** Shown while the image is being read or downloaded. */
  loadingFallback?: React.ReactNode
  annotatable?: boolean
  annotateHidden?: boolean
  onInteractOutside?: React.ComponentProps<typeof DialogContent>['onInteractOutside']
  copySrc?: string
  onPrevious?: (() => void) | null
  position?: { index: number; count: number; help?: string }
  onNext?: (() => void) | null
  /** A video: played under its frame, with each note on the frame it was made on. */
  kind?: 'image' | 'video'
  /** A video opened from a link: its editor tab, reached through Close so no note is dropped. */
  onOpenInEditor?: () => void
  /** An image's File or Link actions menu, shown at the end of the dock. */
  fileMenu?: (close: (after: () => void) => void) => React.ReactNode
  descriptionId?: string
  /** Runs before the viewer returns focus; preventing it keeps focus where the caller put it. */
  onCloseAutoFocus?: (event: Event) => void
  /** Screen-reader-only text kept with the dialog, such as a live step announcement. */
  children?: React.ReactNode
}

export type ViewerActions = {
  focusMedia: () => void
  close: () => Promise<void>
  onEscapeKeyDown: (event: KeyboardEvent) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void
}
