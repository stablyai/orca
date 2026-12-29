import type { ComponentProps } from 'react'
import type { nativeChatToolRunViewedImages } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-viewed-images'
import { Prose } from '../message-content/MobileNativeChatProse'

/** The images a tool run read, under its line. */
export function mobileNativeChatViewedImages(
  images: ReturnType<typeof nativeChatToolRunViewedImages>,
  prose: Pick<ComponentProps<typeof Prose>, 'fontScale' | 'onLongPress'>
): React.JSX.Element[] | undefined {
  // Keyed by path: a read finishing late inserts above images already loaded.
  return images.length > 0
    ? images.map((image) => <Prose key={image.path} block={image} text="" {...prose} />)
    : undefined
}
