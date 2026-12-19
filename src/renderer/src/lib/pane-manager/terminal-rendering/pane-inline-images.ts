import type { ImageAddon } from '@xterm/addon-image'
import type { Terminal } from '@xterm/xterm'
import type { KittyFileRequest } from './terminal-kitty-file-reader'
import { readTerminalKittyFile } from './terminal-kitty-file-reader'
import { refreshTerminalDa1Owner } from '../terminal-protocol/terminal-da1-ownership'
import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  getTerminalImageAddonConstructor,
  primeTerminalImageAddon,
  rearmTerminalImageAddonLoad,
  setTerminalImageAddonLoadHandlers
} from './terminal-image-addon-loader'
import { buildInlineImageAddonOptions } from './terminal-inline-image-options'
import { repaintTerminalAfterImageAdded } from './terminal-image-added-repaint'

type InlineImagePane = Pick<
  ManagedPaneInternal,
  'id' | 'terminal' | 'imageAddon' | 'imageAttachmentDeferred'
>

// Queue enabled panes opened before the lazy chunk resolves; onLoaded drains them.
const panesAwaitingImageAddon = new Set<InlineImagePane>()

// Key by terminal: PTY public pane wrappers lack imageAddon and differ from internal panes.
const terminalsRenderingInlineImages = new WeakMap<Terminal, ImageAddon>()
const imageRepaintByPane = new WeakMap<InlineImagePane, { dispose(): void }>()

export function terminalRendersInlineImages(terminal: Terminal): boolean {
  return terminalsRenderingInlineImages.has(terminal)
}

export type TerminalInlineImageCell = {
  hasCanvas: () => boolean
  readCanvas: () => HTMLCanvasElement | null
  retain: () => () => void
  release: () => void
}

type CapturedImage = {
  hasImageAt: (x: number, y: number) => boolean
  readImageAt: (x: number, y: number) => HTMLCanvasElement | undefined
}

// The pinned addon patch adds this capability; an unpatched addon keeps the conservative fallback.
type ImageAddonWithCapture = ImageAddon & {
  captureImageAtBufferCell?: (x: number, y: number) => CapturedImage | undefined
}

export function captureTerminalInlineImageCell(
  terminal: Terminal,
  x: number,
  y: number
): TerminalInlineImageCell | null {
  const addon: ImageAddonWithCapture | undefined = terminalsRenderingInlineImages.get(terminal)
  if (!addon) {
    return null
  }
  let buffer: Terminal['buffer']['active']
  let marker: ReturnType<Terminal['registerMarker']> | undefined
  let capturedImage: CapturedImage | undefined
  const captureImage = addon.captureImageAtBufferCell
  try {
    buffer = terminal.buffer.active
    if (x < 0 || x >= terminal.cols || y < 0 || y >= buffer.length) {
      return null
    }
    capturedImage = captureImage?.call(addon, x, y)
    if (captureImage ? !capturedImage : !addon.getImageAtBufferCell(x, y)) {
      return null
    }
    if (buffer.type === 'normal') {
      marker = terminal.registerMarker(y - buffer.baseY - buffer.cursorY)
      if (!marker || marker.isDisposed) {
        return null
      }
    }
  } catch {
    return null
  }
  const subscriptions: { dispose: () => void }[] = []
  let retained = 1
  let disposed = false
  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    for (const subscription of subscriptions.splice(0)) {
      subscription.dispose()
    }
    marker?.dispose()
  }
  const releaseLease = (): (() => void) => {
    let released = false
    return () => {
      if (!released) {
        released = true
        if (--retained === 0) {
          dispose()
        }
      }
    }
  }
  try {
    if (marker) {
      subscriptions.push(marker.onDispose(dispose))
    }
    subscriptions.push(terminal.onResize(dispose))
    subscriptions.push(terminal.buffer.onBufferChange(dispose))
    // Without a raster handle, a tracked row alone cannot prove that the clicked tile survived.
    if (!capturedImage) {
      subscriptions.push(terminal.onWriteParsed(dispose))
      subscriptions.push(addon.onImageAdded(dispose))
    }
  } catch {
    dispose()
    return null
  }
  const atCurrentCell = <T>(read: (row: number) => T): T | null => {
    try {
      // The alternate buffer has no scrollback or public marker.
      const row = marker?.line ?? y
      return !disposed &&
        !marker?.isDisposed &&
        row >= 0 &&
        row < buffer.length &&
        x < terminal.cols &&
        terminal.buffer.active === buffer &&
        terminalsRenderingInlineImages.get(terminal) === addon
        ? read(row)
        : null
    } catch {
      return null
    }
  }
  return {
    hasCanvas: () =>
      atCurrentCell((row) =>
        capturedImage ? capturedImage.hasImageAt(x, row) : !!addon.getImageAtBufferCell(x, row)
      ) === true,
    readCanvas: () =>
      atCurrentCell((row) =>
        capturedImage ? capturedImage.readImageAt(x, row) : addon.getImageAtBufferCell(x, row)
      ) ?? null,
    retain: () => {
      retained += 1
      return releaseLease()
    },
    release: releaseLease()
  }
}

export function terminalHasStoredInlineImages(terminal: Terminal): boolean {
  return (terminalsRenderingInlineImages.get(terminal)?.storageUsage ?? 0) > 0
}

setTerminalImageAddonLoadHandlers({
  onLoaded: () => {
    for (const pane of panesAwaitingImageAddon) {
      try {
        attachInlineImages(pane)
      } catch (err) {
        // Contain per-pane errors inside the loader promise so one failure neither strands siblings nor escapes unhandled.
        panesAwaitingImageAddon.delete(pane)
        console.warn('[terminal] deferred inline-image attach failed for pane', pane.id, err)
      }
    }
  }
})

export function attachInlineImages(pane: InlineImagePane): void {
  if (pane.imageAddon) {
    return
  }
  const ImageAddonConstructor = getTerminalImageAddonConstructor()
  if (!ImageAddonConstructor) {
    pane.imageAttachmentDeferred = true
    panesAwaitingImageAddon.add(pane)
    void primeTerminalImageAddon()
    return
  }
  panesAwaitingImageAddon.delete(pane)
  pane.imageAttachmentDeferred = false
  let imageAddon: ImageAddon | null = null
  try {
    const options = {
      ...buildInlineImageAddonOptions(),
      readKittyFile: (request: KittyFileRequest) => readTerminalKittyFile(pane.terminal, request)
    }
    imageAddon = new ImageAddonConstructor(options)
    pane.terminal.loadAddon(imageAddon)
    pane.imageAddon = imageAddon
    const repaint = repaintTerminalAfterImageAdded(pane.terminal, imageAddon)
    if (repaint) {
      imageRepaintByPane.set(pane, repaint)
    }
    terminalsRenderingInlineImages.set(pane.terminal, imageAddon)
  } catch (err) {
    console.warn('[terminal] inline-image addon failed to attach for pane', pane.id, err)
    try {
      imageAddon?.dispose()
    } catch {
      /* Activation may have failed before addon disposal was fully initialized. */
    }
    terminalsRenderingInlineImages.delete(pane.terminal)
    pane.imageAddon = null
  } finally {
    refreshTerminalDa1Owner(pane.terminal)
  }
}

export function detachInlineImages(pane: InlineImagePane): void {
  panesAwaitingImageAddon.delete(pane)
  pane.imageAttachmentDeferred = false
  terminalsRenderingInlineImages.delete(pane.terminal)
  imageRepaintByPane.get(pane)?.dispose()
  imageRepaintByPane.delete(pane)
  if (pane.imageAddon) {
    try {
      pane.imageAddon.dispose()
    } catch {}
    pane.imageAddon = null
  }
}

export function setInlineImagesEnabled(pane: InlineImagePane, enabled: boolean): void {
  if (enabled) {
    attachInlineImages(pane)
  } else {
    rearmTerminalImageAddonLoad()
    detachInlineImages(pane)
  }
}
