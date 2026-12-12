import { createContext } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'

export type MobileNativeChatViewedImage = {
  /** Null while its host is still reading it, and when that read failed. */
  uri: string | null
  label: string
  failed?: true
  /** A transcript thumbnail's place in the image set: one object per drawing. `occurrence` names the row and file drawn, so it outlasts a redraw; absent outside a transcript row. */
  slot?: { occurrence?: string }
}

/** The transcript row being drawn, which tells one occurrence of an image from another of the same file. */
export const MobileNativeChatImageRowContext = createContext<string | undefined>(undefined)

export type MobileNativeChatRowActionsOptions = { rewindable?: true }

// Keep overlays above replaceable rows so echo/transcript swaps cannot close a selected image or actions sheet.
export type MobileNativeChatRowOverlays = {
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
  /** Reads host image paths the phone cannot load itself. */
  imageSource?: MobileNativeChatImageSource
}

export const MobileNativeChatRowOverlaysContext = createContext<MobileNativeChatRowOverlays>({
  openActions: () => {},
  openRewind: () => {}
})
