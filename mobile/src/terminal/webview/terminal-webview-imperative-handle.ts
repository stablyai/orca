import type { RefObject } from 'react'
import { parseTerminalKittyKeyboardFlags } from '../../../../src/shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import type { RuntimeMobileTerminalTheme } from '../../../../src/shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { createTerminalDocumentWrites } from '../output-flow/terminal-output-ack'
import type { TerminalFontStyle } from '../preferences/terminal-font-style'
import type { TerminalCellBox } from '../viewport/terminal-cell-box'
import type { TerminalFitDimensions } from '../viewport/terminal-grid-fit'
import type { TerminalInit, TerminalWebViewHandle } from './terminal-webview-contract'
import type {
  TerminalFrame,
  TerminalHostSettings,
  TerminalWebViewCommand
} from './terminal-webview-messages'
import type { createTerminalWebViewReadyPromises } from './terminal-webview-ready-promises'

export function createTerminalWebViewImperativeHandle(args: {
  pingsOnForegroundRecovery: () => boolean
  isWebReadyRef: RefObject<boolean>
  pendingPingIdRef: RefObject<number | null>
  cellBoxRef: RefObject<TerminalCellBox | null>
  engineError: string | null
  armWebReadyWatchdog: () => void
  sendToDocument: (msg: TerminalWebViewCommand) => number
  postMessage: (msg: TerminalWebViewCommand) => void
  promises: ReturnType<typeof createTerminalWebViewReadyPromises>
  writeCoalescer: ReturnType<typeof createTerminalDocumentWrites>
  fitDimensions: (frame: TerminalFrame) => TerminalFitDimensions | null
  terminalTheme?: RuntimeMobileTerminalTheme
  hostSettingsRef: RefObject<TerminalHostSettings | undefined>
  textScale: number
  fontStyle: TerminalFontStyle
}): TerminalWebViewHandle {
  const {
    armWebReadyWatchdog,
    cellBoxRef,
    engineError,
    fitDimensions,
    fontStyle,
    hostSettingsRef,
    isWebReadyRef,
    pendingPingIdRef,
    pingsOnForegroundRecovery,
    postMessage,
    promises,
    sendToDocument,
    terminalTheme,
    textScale,
    writeCoalescer
  } = args
  return {
    prepareForForegroundRecovery() {
      if (!pingsOnForegroundRecovery()) {
        return
      }
      // Only direct ping bypasses invalid readiness; queue init/write until this exact document proves liveness.
      isWebReadyRef.current = false
      armWebReadyWatchdog()
      pendingPingIdRef.current = sendToDocument({ type: 'ping' })
    },
    hasIntactBuffer: () =>
      !pingsOnForegroundRecovery() &&
      isWebReadyRef.current &&
      promises.committedGeneration() !== null &&
      engineError === null,
    repaintSurface() {
      postMessage({ type: 'repaint' })
    },
    currentGeneration: () => promises.currentGeneration(),
    write(data: string) {
      writeCoalescer.write(data)
    },
    ...writeCoalescer.parseAck,
    init({
      cols,
      rows,
      initialData,
      preserveScroll,
      oscLinks,
      kittyFlags,
      frame,
      onCommitted
    }: TerminalInit) {
      // The init snapshot supersedes buffered chunks; clear them before arming the new generation.
      writeCoalescer.clear()
      // Arm ready with a monotonic generation before posting init so a synchronous reply cannot be lost.
      const generation = promises.armReady(onCommitted)
      postMessage({
        type: 'init',
        generation,
        cols,
        rows,
        initialData,
        oscLinks,
        kittyKeyboardFlags: parseTerminalKittyKeyboardFlags(kittyFlags),
        terminalTheme,
        ...hostSettingsRef.current,
        fontScale: textScale,
        fontStyle,
        preserveScroll,
        frame
      })
      return generation
    },
    resize(cols: number, rows: number, frame: TerminalFrame | null) {
      writeCoalescer.flushNow()
      postMessage({ type: 'resize', cols, rows, frame })
    },
    reflow(cols: number, rows: number, frame: TerminalFrame | null) {
      writeCoalescer.flushNow()
      postMessage({ type: 'reflow', cols, rows, frame })
    },
    clear() {
      promises.abortReady()
      writeCoalescer.clear()
      postMessage({ type: 'clear' })
    },
    fitDimensions,
    measuredCellBox: () => cellBoxRef.current,
    scrollToBottom() {
      writeCoalescer.flushNow()
      postMessage({ type: 'scroll-to-bottom' })
    },
    resetZoom() {
      postMessage({ type: 'reset-zoom' })
    },
    cancelSelect() {
      postMessage({ type: 'cancel-select' })
    },
    doSelectAll() {
      postMessage({ type: 'do-select-all' })
    },
    awaitReady: promises.awaitReady
  }
}
