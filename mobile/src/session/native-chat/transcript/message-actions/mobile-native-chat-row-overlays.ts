import { createContext } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatImageSource } from '../../visual/mobile-native-chat-image-preview'

export type MobileNativeChatViewedImage = { uri: string; label: string }

export type MobileNativeChatRowActionsOptions = { rewindable?: true }

// Keep overlays above replaceable rows so echo/transcript swaps cannot close a selected image or actions sheet.
export type MobileNativeChatRowOverlays = {
  /** Absent outside a transcript's overlay host, where no viewer can open. */
  openImage?: (image: MobileNativeChatViewedImage) => void
  /** A drawn transcript image joins the set its viewer steps through; `node` is its thumbnail, which orders it. Returns its removal. */
  registerImage?: (image: MobileNativeChatViewedImage, node: () => unknown) => () => void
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
