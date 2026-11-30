import type { HostInstance, ImageLoadEvent } from 'react-native'
import type { BrowserScreencastFrame } from './browser-screencast-protocol'
import { MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS } from './browser-screencast-request-parameters'
import type { FrameLayer } from './mobile-browser-frame-state'
import { createBrowserFrameDataUri } from './browser-frame-data-uri'
import {
  loadBrowserImageSource,
  updateBrowserLayerVisibility,
  type BrowserFrameImageInstance
} from './browser-frame-layer-paint'

// Mount both layers without requesting the first native URL twice.
const EMPTY_FRAME_URI =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

type QueuedFrame = {
  frame: BrowserScreencastFrame
  cacheKey: string
  onSettled?: (displayed: boolean) => void
}
type ShownBrowserFrame = QueuedFrame & { uri: string }

/** What a layer's Image holds natively, and whether that source has answered yet. */
type LayerState = {
  uri: string | null
  status: 'loading' | 'ready' | 'failed'
  cancelDecode?: () => void
}

type BrowserFramePacerDeps = {
  initialUri: string | null
  /** The source the layers mount with; later frames are written natively. */
  setFrameUri: (uri: string | null) => void
  onShown: (shown: ShownBrowserFrame) => void
}

/** What one layer's `<View>` and `<Image>` hand the pacer. Stable, so binding them re-renders nothing. */
export type BrowserFrameLayerBinding = {
  attachView: (view: HostInstance | null) => void
  attachImage: (image: BrowserFrameImageInstance | null) => void
  onLoad: (event: ImageLoadEvent) => void
  onError: () => void
}

// Decode each frame on hidden layer, then flip opacity at most once per interval.
// Write only changed sources to idle layers: unchanged sources emit no native answer. replace may overwrite loading layer; newest source answers.
export function createBrowserFramePacer(deps: BrowserFramePacerDeps) {
  const views: [HostInstance | null, HostInstance | null] = [null, null]
  const images: [BrowserFrameImageInstance | null, BrowserFrameImageInstance | null] = [null, null]
  const layers: [LayerState, LayerState] = [
    { uri: deps.initialUri, status: 'ready' },
    { uri: deps.initialUri, status: 'ready' }
  ]
  let mountedUri = deps.initialUri
  let visible: FrameLayer = 0
  // The frame to show once the hidden layer has decoded it.
  let target: ShownBrowserFrame | null = null
  let queued: QueuedFrame | null = null
  let lastAppliedAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const hiddenLayer = (): FrameLayer => (visible === 0 ? 1 : 0)

  function write(layer: FrameLayer, uri: string): void {
    if (layers[layer].uri === uri) {
      return
    }
    layers[layer].cancelDecode?.()
    layers[layer] = { uri, status: 'loading' }
    load(layer, uri)
  }

  function load(layer: FrameLayer, uri: string): void {
    const image = images[layer]
    if (!image) {
      return
    }
    const state = layers[layer]
    const stillLoading = (): boolean =>
      images[layer] === image && layers[layer] === state && state.status === 'loading'
    state.cancelDecode = loadBrowserImageSource(image, uri, {
      onDisplayable: () => {
        if (stillLoading()) {
          settle(layer, uri)
        }
      },
      onUndecodable: () => {
        if (stillLoading()) {
          fail(layer)
        }
      }
    })
  }

  function flip(layer: FrameLayer, shown: ShownBrowserFrame): void {
    target = null
    visible = layer
    updateBrowserLayerVisibility(views, layer)
    deps.onShown(shown)
    shown.onSettled?.(true)
  }

  function settle(layer: FrameLayer, uri: string | undefined): void {
    if (layers[layer].uri !== uri || layers[layer].status !== 'loading') {
      return
    }
    layers[layer].status = 'ready'
    if (target?.uri === uri && layer !== visible) {
      flip(layer, target)
    }
    drain()
  }

  function fail(layer: FrameLayer): void {
    layers[layer].status = 'failed'
    if (layer !== visible && target?.uri === layers[layer].uri) {
      const failed = target
      target = null
      failed.onSettled?.(false)
    }
    drain()
  }

  function show(next: QueuedFrame): void {
    const shown = { ...next, uri: createBrowserFrameDataUri(next.frame) }
    if (mountedUri === null && next.onSettled) {
      mountedUri = EMPTY_FRAME_URI
      deps.setFrameUri(mountedUri)
    }
    if (mountedUri === null) {
      mountedUri = shown.uri
      deps.setFrameUri(shown.uri)
      write(0, shown.uri)
      write(1, shown.uri)
      deps.onShown(shown)
      return
    }
    const hidden = hiddenLayer()
    const layer = layers[hidden]
    if (layer.uri !== shown.uri) {
      target = shown
      write(hidden, shown.uri)
    } else if (layer.status === 'ready') {
      // Why: an unchanged source reloads nothing, so it flips now (caret blink).
      flip(hidden, shown)
    } else {
      shown.onSettled?.(false)
    }
  }

  // Why: never cut a decode short; re-pointing an Android layer mid-decode stalls flips under load.
  function drain(): void {
    if (timer !== null || queued === null || layers[hiddenLayer()].status === 'loading') {
      return
    }
    const wait =
      'url' in queued.frame ? 0 : lastAppliedAt + MOBILE_BROWSER_FRAME_MIN_INTERVAL_MS - Date.now()
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null
        drain()
      }, wait)
      return
    }
    const next = queued
    queued = null
    lastAppliedAt = Date.now()
    show(next)
  }

  // Why: static UI changes can be the last frame Chromium emits, so the newest is held, not dropped.
  function push(
    frame: BrowserScreencastFrame,
    cacheKey: string,
    onSettled?: (displayed: boolean) => void
  ): void {
    queued = { frame, cacheKey, onSettled }
    drain()
  }

  /** The old subscription can no longer publish its pending frame. */
  function reset(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const hidden = hiddenLayer()
    if (layers[hidden].status === 'loading') {
      layers[hidden].cancelDecode?.()
      layers[hidden] = { uri: null, status: 'ready' }
    }
    queued = null
    target = null
    lastAppliedAt = 0
  }

  /** Resets and puts `uri` on both layers, or unmounts them. */
  function replace(uri: string | null): void {
    reset()
    visible = 0
    updateBrowserLayerVisibility(views, visible)
    mountedUri = uri
    deps.setFrameUri(uri)
    if (uri === null) {
      layers[0].cancelDecode?.()
      layers[1].cancelDecode?.()
      layers[0] = { uri: null, status: 'ready' }
      layers[1] = { uri: null, status: 'ready' }
      return
    }
    write(0, uri)
    write(1, uri)
  }

  function bindLayer(layer: FrameLayer): BrowserFrameLayerBinding {
    return {
      attachView: (view) => {
        views[layer] = view
        updateBrowserLayerVisibility(views, visible)
      },
      attachImage: (image) => {
        images[layer] = image
        layers[layer].cancelDecode?.()
        if (image === null || mountedUri === null) {
          return
        }
        // A fresh Image loads the source it mounted with; put back the one this layer held.
        const uri = layers[layer].uri ?? mountedUri
        layers[layer] = { uri, status: 'loading' }
        load(layer, uri)
      },
      // Web settles via HTMLImageElement.decode() on the layer's own image.
      onLoad: (event) => settle(layer, event.nativeEvent.source?.uri),
      onError: () => fail(layer)
    }
  }

  return {
    hasFrame: (): boolean => mountedUri !== null,
    layers: [bindLayer(0), bindLayer(1)] as const,
    push,
    replace,
    reset
  }
}
