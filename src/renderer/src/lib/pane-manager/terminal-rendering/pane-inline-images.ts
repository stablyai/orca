import type { ImageAddon } from '@xterm/addon-image'
import type { Terminal } from '@xterm/xterm'
import {
  SIXEL_READ_QUERIES_RE,
  extractSixelReadQueries
} from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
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

const MAX_DEFERRED_READ_CHARS = 4096
type DeferredAttachment = {
  pane: ManagedPaneInternal
  // A failed load keeps the pane for retry, but its queries expire.
  reads?: { data: string; answer: (data: string) => void } | null
}
const panesAwaitingImageAddon = new Map<Terminal, DeferredAttachment>()

// Key by terminal: PTY public pane wrappers lack imageAddon and differ from internal panes.
const terminalsRenderingInlineImages = new WeakMap<Terminal, ImageAddon>()
const imageRepaintByPane = new WeakMap<ManagedPaneInternal, { dispose(): void }>()

export function terminalRendersInlineImages(terminal: Terminal): boolean {
  return terminalsRenderingInlineImages.has(terminal)
}

export function discardDeferredSixelReads(terminal: Terminal): void {
  const waiting = panesAwaitingImageAddon.get(terminal)
  if (waiting?.reads) {
    waiting.reads = undefined
  }
}

export function answerSixelReadQueries(
  terminal: Terminal,
  data: string,
  answer: (data: string) => void
): void {
  const waiting = panesAwaitingImageAddon.get(terminal)
  if (waiting && waiting.reads !== null) {
    const prior = waiting.reads?.answer === answer ? waiting.reads.data : ''
    waiting.reads = {
      answer,
      data: prior + extractSixelReadQueries(data, MAX_DEFERRED_READ_CHARS - prior.length)
    }
    return
  }
  const addon = terminalsRenderingInlineImages.get(terminal)
  // Call the pinned addon's read handler now. A queued write can lose its reply to reveal replay.
  if (
    !addon ||
    !('_xtermGraphicsAttributes' in addon) ||
    typeof addon._xtermGraphicsAttributes !== 'function'
  ) {
    return
  }
  for (const [, item, action] of data.matchAll(SIXEL_READ_QUERIES_RE)) {
    addon._xtermGraphicsAttributes([Number(item), Number(action)])
  }
}

export function terminalHasStoredInlineImages(terminal: Terminal): boolean {
  return (terminalsRenderingInlineImages.get(terminal)?.storageUsage ?? 0) > 0
}

setTerminalImageAddonLoadHandlers({
  onLoaded: () => {
    for (const { pane, reads } of panesAwaitingImageAddon.values()) {
      try {
        attachInlineImages(pane)
        if (pane.imageAddon && reads) {
          reads.answer(reads.data)
        }
      } catch (err) {
        // Contain per-pane errors inside the loader promise so one failure neither strands siblings nor escapes unhandled.
        panesAwaitingImageAddon.delete(pane.terminal)
        console.warn('[terminal] deferred inline-image attach failed for pane', pane.id, err)
      }
    }
  },
  onFailed: () => {
    for (const waiting of panesAwaitingImageAddon.values()) {
      waiting.reads = null
    }
  }
})

export function attachInlineImages(pane: ManagedPaneInternal): void {
  if (pane.imageAddon) {
    return
  }
  const ImageAddonConstructor = getTerminalImageAddonConstructor()
  if (!ImageAddonConstructor) {
    pane.imageAttachmentDeferred = true
    const waiting = panesAwaitingImageAddon.get(pane.terminal)
    if (!waiting || waiting.reads === null) {
      panesAwaitingImageAddon.set(pane.terminal, { pane })
    }
    void primeTerminalImageAddon()
    return
  }
  panesAwaitingImageAddon.delete(pane.terminal)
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

export function detachInlineImages(pane: ManagedPaneInternal): void {
  panesAwaitingImageAddon.delete(pane.terminal)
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

export function setInlineImagesEnabled(pane: ManagedPaneInternal, enabled: boolean): void {
  if (enabled) {
    attachInlineImages(pane)
  } else {
    rearmTerminalImageAddonLoad()
    detachInlineImages(pane)
  }
}
