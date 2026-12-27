import {
  useNativeChatMarkdownImageSize,
  type NativeChatImageDimensions
} from './native-chat-image-reservation'

/** Holds an unloaded image's space. Table cells shrink a canvas like an image, but not a sized box. */
export function NativeChatImageSpacer({ w, h }: NativeChatImageDimensions): React.JSX.Element {
  return <canvas width={w} height={h} aria-hidden className={useNativeChatMarkdownImageSize()} />
}
