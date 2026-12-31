import { createContext, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'

export type MobileNativeChatViewedImage = {
  /** Null while its host is still reading it, and when that read failed. */
  uri: string | null
  label: string
  failed?: true
  /** Row and source identify a thumbnail across remounts without copying a large data URI. */
  slot?: { row: string | undefined; source: string }
  /** The element it was opened from, for one no transcript row registers. */
  thumbnail?: () => unknown
}

/** The transcript row being drawn, which tells one occurrence of an image from another of the same file. */
export const MobileNativeChatImageRowContext = createContext<string | undefined>(undefined)

export type MobileNativeChatRowActionsOptions = { rewindable?: true }

// Keep overlays above replaceable rows so echo/transcript swaps cannot close a selected image or actions sheet.
type MobileNativeChatRowOverlays = {
  /** Absent outside a transcript's overlay host, where no viewer can open. */
  openImage?: (image: MobileNativeChatViewedImage) => void
  /** A drawn transcript image, loaded or not, joins the set its viewer steps through; `node` is its thumbnail, which orders it. Returns its removal. */
  registerImage?: (image: MobileNativeChatViewedImage, node: () => unknown) => () => void
  /** Its thumbnail could not be decoded, so the viewer does not step to it. */
  failImage?: (image: MobileNativeChatViewedImage) => void
  /** A long press buzzes as the sheet opens; a tap on ⋯ opens it silently. */
  openActions: (
    message: NativeChatMessage,
    via?: 'longPress' | 'press',
    options?: MobileNativeChatRowActionsOptions
  ) => void
  /** Confirms, then rewinds the chat to this user message; explains instead when it can't now. */
  openRewind: (itemId: string) => void
  /** Edits the composer's draft; empty while no composer shows or something is open over the chat. */
  quoteDraftRef?: RefObject<Dispatch<SetStateAction<string>> | undefined>
  /** Reads host image paths the phone cannot load itself. */
  imageSource?: MobileNativeChatImageSource
  /** Opens a tapped link by the chat's link setting; `ask` shows the choices where the caller can. */
  routeLink?: (url: string, ask: (url: string) => void) => void
  /** Absent where the host can't open a browser tab for this chat. */
  openLinkInOrca?: (url: string) => void
  /** Whether the chat's composer is shown and editable, so Select text may quote into its draft. */
  reportComposerPresent?: (present: boolean) => void
}

export const MobileNativeChatRowOverlaysContext = createContext<MobileNativeChatRowOverlays>({
  openActions: () => {},
  openRewind: () => {}
})
