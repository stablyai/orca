import type { ReactNode } from 'react'
import type { NativeChatImageRefBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { Prose } from '../message-content/MobileNativeChatProse'

/** A tool run's viewed images as prose images; none, so the run draws no image strip. */
export function viewedImageProse(
  images: readonly NativeChatImageRefBlock[],
  fontScale: number,
  onLongPress: (() => void) | undefined
): ReactNode {
  return images.length > 0
    ? // Keyed by path: a read finishing late inserts above images already loaded.
      images.map((image) => (
        <Prose
          key={image.path}
          block={image}
          text=""
          fontScale={fontScale}
          onLongPress={onLongPress}
        />
      ))
    : undefined
}
