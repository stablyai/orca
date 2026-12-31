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
import { isElementInVisiblePaneManager } from '../pane-manager-registry'

// Cross-pane decoded RGBA budget across all live terminals (single pane still gets its full 32 MiB limit).
const RENDERER_INLINE_IMAGE_STORAGE_BUDGET_MB = 48

// Queue enabled panes opened before the lazy chunk resolves; onLoaded drains them.
const panesAwaitingImageAddon = new Set<ManagedPaneInternal>()
// LRU order of panes holding decoded inline images; oldest hidden panes reset first when over budget.
const panesWithStoredImages = new Set<ManagedPaneInternal>()

function enforceRendererInlineImageBudget(activePane: ManagedPaneInternal): void {
  panesWithStoredImages.delete(activePane)
  if ((activePane.imageAddon?.storageUsage ?? 0) > 0) {
    panesWithStoredImages.add(activePane)
  }
  let totalMb = 0
  for (const pane of panesWithStoredImages) {
    const usage = pane.imageAddon?.storageUsage ?? 0
    if (usage <= 0) {
      panesWithStoredImages.delete(pane)
      continue
    }
    totalMb += usage
  }
  if (totalMb <= RENDERER_INLINE_IMAGE_STORAGE_BUDGET_MB) {
    return
  }
  const evictPass = (hiddenOnly: boolean): void => {
    for (const pane of panesWithStoredImages) {
      if (totalMb <= RENDERER_INLINE_IMAGE_STORAGE_BUDGET_MB) {
        return
      }
      if (pane === activePane || !pane.imageAddon) {
        continue
      }
      if (hiddenOnly && isElementInVisiblePaneManager(pane.container)) {
        continue
      }
      const usage = pane.imageAddon.storageUsage ?? 0
      try {
        pane.imageAddon.reset()
      } catch {}
      panesWithStoredImages.delete(pane)
      totalMb -= usage
    }
  }
  evictPass(true)
  if (totalMb > RENDERER_INLINE_IMAGE_STORAGE_BUDGET_MB) {
    evictPass(false)
  }
}

// Key by terminal: PTY public pane wrappers lack imageAddon and differ from internal panes.
const terminalsRenderingInlineImages = new WeakMap<Terminal, ImageAddon>()
const imageRepaintByPane = new WeakMap<ManagedPaneInternal, { dispose(): void }>()

export function terminalRendersInlineImages(terminal: Terminal): boolean {
  return terminalsRenderingInlineImages.has(terminal)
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

export function attachInlineImages(pane: ManagedPaneInternal): void {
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
    const repaint = repaintTerminalAfterImageAdded(pane.terminal, imageAddon, () =>
      enforceRendererInlineImageBudget(pane)
    )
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
  panesAwaitingImageAddon.delete(pane)
  panesWithStoredImages.delete(pane)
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
