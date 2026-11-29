import type { HostInstance } from 'react-native'
import type { FrameLayer } from './mobile-browser-frame-state'
import type {
  BrowserFrameDisplayHandlers,
  BrowserFrameImageInstance
} from './browser-frame-layer-paint'

const FRAME_DECODE_TIMEOUT_MS = 3_000

export function updateBrowserLayerVisibility(
  layers: [HostInstance | null, HostInstance | null],
  visible: FrameLayer
): void {
  for (const [index, layer] of layers.entries()) {
    if (layer instanceof HTMLElement) {
      layer.style.opacity = index === visible ? '1' : '0'
    }
  }
}

export function loadBrowserImageSource(
  image: BrowserFrameImageInstance,
  uri: string,
  handlers: BrowserFrameDisplayHandlers
): (() => void) | undefined {
  if (!(image instanceof HTMLImageElement)) {
    handlers.onUndecodable()
    return undefined
  }
  if (image.getAttribute('src') !== uri) {
    image.src = uri
  }
  const timeout = setTimeout(handlers.onUndecodable, FRAME_DECODE_TIMEOUT_MS)
  void image.decode().then(
    () => {
      clearTimeout(timeout)
      handlers.onDisplayable()
    },
    () => {
      clearTimeout(timeout)
      handlers.onUndecodable()
    }
  )
  return () => clearTimeout(timeout)
}
