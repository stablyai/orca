import { createContext } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type {
  MobileNativeChatImageReference,
  MobileNativeChatImageSource
} from '../../visual/mobile-native-chat-image-preview'

export type MobileNativeChatViewedImage = { label: string } & MobileNativeChatImageReference

export type MobileNativeChatImageGroup = {
  images: readonly MobileNativeChatViewedImage[]
  index: number
  hostUris?: ReadonlyMap<string, string | null>
}

// Keep overlays above replaceable rows so echo/transcript swaps cannot close a selected image or actions sheet.
export type MobileNativeChatRowOverlays = {
  openImage?: (image: { uri: string; label: string } | MobileNativeChatImageGroup) => void
  openActions: (message: NativeChatMessage) => void
  /** Confirms, then rewinds the chat to this user message; explains instead when it can't now. */
  openRewind: (itemId: string) => void
  /** Reads host image paths the phone cannot load itself. */
  imageSource?: MobileNativeChatImageSource
}

export const MobileNativeChatRowOverlaysContext = createContext<MobileNativeChatRowOverlays>({
  openActions: () => {},
  openRewind: () => {}
})
