import type { HostInstance, ImageInstance, ImageLoadEvent } from 'react-native'
import type { BrowserScreencastFrame } from './browser-screencast-protocol'
import type { FrameLayer } from './mobile-browser-frame-state'
import { createBrowserFrameDataUri } from './browser-frame-data-uri'
import {
  updateBrowserImageSource,
  updateBrowserLayerVisibility,
  whenBrowserFrameDisplayable
} from './browser-frame-layer-paint'

type QueuedFrame = { frame: BrowserScreencastFrame; cacheKey: string; ack: (seq: number) => void }
type ShownBrowserFrame = Pick<QueuedFrame, 'frame' | 'cacheKey'> & { uri: string }

/** What a layer's Image holds natively, and whether that source has answered yet. */
type LayerState = { uri: string | null; status: 'loading' | 'ready' | 'failed' }

type BrowserFramePacerDeps = {
  initialUri: string | null
  /** The source the layers mount with; later frames are written natively. */
  setFrameUri: (uri: string | null) => void
  onShown: (shown: ShownBrowserFrame) => void
}

/** What one layer's `<View>` and `<Image>` hand the pacer. Stable, so binding them re-renders nothing. */
export type BrowserFrameLayerBinding = {
  attachView: (view: HostInstance | null) => void
  attachImage: (image: ImageInstance | null) => void
  onLoad: (event: ImageLoadEvent) => void
  onError: () => void
}

// Decode each frame on hidden layer, then flip opacity at most once per interval.
// Write only changed sources to idle layers: unchanged sources emit no native answer. replace may overwrite loading layer; newest source answers.
export function createBrowserFramePacer(deps: BrowserFramePacerDeps) {
  const views: [HostInstance | null, HostInstance | null] = [null, null]
  const images: [ImageInstance | null, ImageInstance | null] = [null, null]
  const layers: [LayerState, LayerState] = [
    { uri: deps.initialUri, status: 'ready' },
    { uri: deps.initialUri, status: 'ready' }
  ]
  let mountedUri = deps.initialUri
  let visible: FrameLayer = 0
  // The frame to show once the hidden layer has decoded it.
  let target: ShownBrowserFrame | null = null
  let queued: QueuedFrame | null = null

  const hiddenLayer = (): FrameLayer => (visible === 0 ? 1 : 0)

  function write(layer: FrameLayer, uri: string): void {
    if (layers[layer].uri === uri) {
      return
    }
    layers[layer] = { uri, status: 'loading' }
    updateBrowserImageSource(images[layer], uri)
    awaitDecode(layer, uri)
  }

  // Why: a web `background-image` write fires no load event; native answers through onLoad.
  function awaitDecode(layer: FrameLayer, uri: string): void {
    whenBrowserFrameDisplayable(uri, {
      onDisplayable: () => settle(layer, uri),
      onUndecodable: () => {
        if (layers[layer].uri === uri) {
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
  }

  function settle(layer: FrameLayer, uri: string | undefined): void {
    if (layers[layer].uri !== uri) {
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
    if (target?.uri === layers[layer].uri) {
      target = null
    }
    drain()
  }

  function show({ frame, cacheKey, ack }: QueuedFrame): void {
    // Give credit when the decoder has room, including for any superseded frames.
    ack(frame.seq)
    const shown = { frame, cacheKey, uri: createBrowserFrameDataUri(frame) }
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
    }
  }

  // Why: never cut a decode short; re-pointing an Android layer mid-decode stalls flips under load.
  // Server pacing + credit windowing already bound throughput, so decoded frames display immediately without phase-beating.
  function drain(): void {
    if (queued === null || layers[hiddenLayer()].status === 'loading') {
      return
    }
    const next = queued
    queued = null
    show(next)
  }

  // Static UI changes can be the last frame Chromium emits, so keep the newest.
  function push(frame: BrowserScreencastFrame, cacheKey: string, ack: (seq: number) => void): void {
    queued = { frame, cacheKey, ack }
    drain()
  }

  /** Drops every queued frame; a load already under way still answers for its layer. */
  function reset(): void {
    queued = null
    target = null
  }

  /** Resets and puts `uri` on both layers, or unmounts them. */
  function replace(uri: string | null): void {
    reset()
    visible = 0
    updateBrowserLayerVisibility(views, visible)
    mountedUri = uri
    deps.setFrameUri(uri)
    if (uri === null) {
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
        if (image === null || mountedUri === null) {
          return
        }
        // A fresh Image loads the source it mounted with; put back the one this layer held.
        const held = layers[layer].uri
        layers[layer] = { uri: mountedUri, status: 'loading' }
        awaitDecode(layer, mountedUri)
        if (held !== null) {
          write(layer, held)
        }
      },
      // Why: RN Web's own load event carries no source, so the web settles only through its probe.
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
