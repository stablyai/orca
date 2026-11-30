import type { HostInstance, ImageInstance } from 'react-native'
import type { FrameLayer } from './mobile-browser-frame-state'

export type BrowserFrameImageInstance = ImageInstance | HTMLImageElement

/** Told when a frame the pane has already handed to a layer is safe to show, or never will be. */
export type BrowserFrameDisplayHandlers = {
  onDisplayable: () => void
  onUndecodable: () => void
}

export function updateBrowserLayerVisibility(
  layers: [HostInstance | null, HostInstance | null],
  visible: FrameLayer
): void {
  for (const [index, layer] of layers.entries()) {
    layer?.setNativeProps({ style: { opacity: index === visible ? 1 : 0 } })
  }
}

export function loadBrowserImageSource(
  image: BrowserFrameImageInstance,
  uri: string,
  _handlers: BrowserFrameDisplayHandlers
): (() => void) | undefined {
  if ('setNativeProps' in image) {
    const source = [{ uri }]
    image.setNativeProps({ source, src: source })
  }
  return undefined
}
