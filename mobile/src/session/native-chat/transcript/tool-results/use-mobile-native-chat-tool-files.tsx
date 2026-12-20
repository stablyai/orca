import { useContext, useMemo, type ReactNode } from 'react'
import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatToolRunMedia,
  nativeChatToolRunViewedImages
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-viewed-images'
import { MobileNativeChatMediaContext } from '../../media/mobile-native-chat-media-context'
import { Prose } from '../message-content/MobileNativeChatProse'

/** The images and players a run's tools gave the chat; undefined when there are none. */
export function useMobileNativeChatToolFiles(
  blocks: readonly NativeChatBlock[],
  fontScale: number,
  onLongPress: () => void
): ReactNode {
  const Media = useContext(MobileNativeChatMediaContext)
  const images = useMemo(() => nativeChatToolRunViewedImages(blocks), [blocks])
  const media = useMemo(() => nativeChatToolRunMedia(blocks), [blocks])
  if (images.length === 0 && (!Media || media.length === 0)) {
    return undefined
  }
  // Keyed by path: a read finishing late inserts above files already loaded.
  return (
    <>
      {images.map((image) => (
        <Prose
          key={image.path}
          block={image}
          text=""
          fontScale={fontScale}
          onLongPress={onLongPress}
        />
      ))}
      {Media
        ? media.map((path) => (
            <Media key={path} pathText={path} fontScale={fontScale} onLongPress={onLongPress} />
          ))
        : null}
    </>
  )
}
