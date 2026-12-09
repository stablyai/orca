import { useCallback, useEffect, useMemo, useRef } from 'react'
import { readTerminalCellBox, type TerminalCellBox } from '../viewport/terminal-cell-box'
import { fitDimensionsFromCell } from '../viewport/terminal-grid-fit'
import type { TerminalWebViewHandle, TerminalWebViewProps } from './terminal-webview-contract'
import { createTerminalWebViewImperativeHandle } from './terminal-webview-imperative-handle'
import { useTerminalWebViewEngineErrorState } from './terminal-webview-engine-error-state'
import { useTerminalWebReadyWatchdog } from './terminal-webview-ready-watchdog'
import type { TerminalFrame, TerminalWebViewCommand } from './terminal-webview-messages'
import { createTerminalWebViewPendingMessages } from './terminal-webview-pending-messages'
import { dispatchTerminalWebViewNotification } from './terminal-webview-notification-dispatch'
import { routeTerminalQueryReply } from './terminal-webview-query-reply-routing'
import { useTerminalWebViewReadyPromises } from './terminal-webview-ready-promises'
import { createTerminalDocumentWrites } from '../output-flow/terminal-output-ack'
import { isTerminalGestureInput } from '../pointer-input/terminal-gesture-input'
import { DEFAULT_TERMINAL_FONT_STYLE } from '../preferences/terminal-font-style'
import {
  terminalChromeColors,
  useTerminalDocumentSettingsSync
} from './use-terminal-document-settings-sync'

// Share readiness, queues, coalescing and imperative handles across hosts; only document command/notify transport differs.

export type TerminalWebViewTransport = {
  post: (command: TerminalWebViewCommand & { id: number }) => void
  // Native recovery must ping the exact retained document because iOS can lose its JS state; embedded pages have no separate process.
  pingsOnForegroundRecovery: () => boolean
  // False for an in-process document: no bridge hop to batch writes for, and posts keep their callbacks (parse acks rely on it).
  coalesce?: boolean
}

export function useTerminalWebViewController(
  props: TerminalWebViewProps,
  transport: TerminalWebViewTransport
) {
  const {
    terminalTheme,
    hostSettings,
    interactionActive = true,
    textScale = 1,
    fontStyle = DEFAULT_TERMINAL_FONT_STYLE,
    onWebReady,
    onEngineError,
    onTerminalInput,
    onTerminalQueryReply,
    onTerminalInteraction,
    onTerminalTap,
    onFileTap,
    onOpenUrl,
    onCellBoxChange
  } = props
  const { coalesce, pingsOnForegroundRecovery, post } = transport
  const isWebReadyRef = useRef(false)
  const onDropPendingWriteRef = useRef<((ackId: number) => void) | null>(null)
  const pendingMessages = useMemo(
    () =>
      createTerminalWebViewPendingMessages((dropped) => {
        if (dropped.ackId !== undefined) {
          onDropPendingWriteRef.current?.(dropped.ackId)
        }
      }),
    []
  )
  const messageIdRef = useRef(0)
  const pendingPingIdRef = useRef<number | null>(null)
  // Await init’s ready after its render chain so follow-up fit uses its measured cell box.
  const promises = useTerminalWebViewReadyPromises()
  const cellBoxRef = useRef<TerminalCellBox | null>(null)
  const { clearEngineError, engineError, reportEngineError, reportNativeEngineError } =
    useTerminalWebViewEngineErrorState(onEngineError)
  const { armWebReadyWatchdog, clearWebReadyWatchdog } = useTerminalWebReadyWatchdog(
    isWebReadyRef,
    reportEngineError
  )

  const sendToDocument = useCallback(
    (msg: TerminalWebViewCommand) => {
      messageIdRef.current += 1
      const id = messageIdRef.current
      post({ ...msg, id })
      return id
    },
    [post]
  )

  const flushPendingMessages = useCallback(() => {
    pendingMessages.flush(sendToDocument)
  }, [pendingMessages, sendToDocument])

  const postMessage = useCallback(
    (msg: TerminalWebViewCommand) => {
      if (!isWebReadyRef.current) {
        pendingMessages.queue(msg)
        return
      }
      sendToDocument(msg)
    },
    [pendingMessages, sendToDocument]
  )

  // Native coalesces busy PTY output to avoid paying bridge/IPC/paint overhead for every stream frame.
  const writeCoalescer = useMemo(
    () =>
      createTerminalDocumentWrites(postMessage, {
        coalesce,
        getGeneration: () => promises.currentGeneration()
      }),
    [coalesce, postMessage, promises]
  )

  useEffect(() => {
    onDropPendingWriteRef.current = writeCoalescer.abortPending
    return () => {
      onDropPendingWriteRef.current = null
      promises.abortReady()
      writeCoalescer.clear()
    }
  }, [promises, writeCoalescer])

  const confirmWebReady = useCallback(
    (notifyParent: boolean) => {
      pendingPingIdRef.current = null
      isWebReadyRef.current = true
      clearWebReadyWatchdog()
      clearEngineError()
      if (notifyParent) {
        onWebReady?.()
      }
      // Reload drops commands; readiness must restore the selected theme even if its React value did not change.
      sendToDocument({ type: 'set-interaction-active', active: interactionActive })
      sendToDocument({ type: 'set-theme', terminalTheme })
      sendToDocument({ type: 'set-chrome', chrome: terminalChromeColors() })
      flushPendingMessages()
    },
    [
      interactionActive,
      clearEngineError,
      clearWebReadyWatchdog,
      flushPendingMessages,
      onWebReady,
      sendToDocument,
      terminalTheme
    ]
  )

  useEffect(() => {
    if (isWebReadyRef.current) {
      sendToDocument({ type: 'set-interaction-active', active: interactionActive })
    }
  }, [sendToDocument, interactionActive])

  const receive = useCallback(
    (msg: Record<string, unknown>) => {
      routeTerminalQueryReply(msg, onTerminalQueryReply)
      if (
        interactionActive &&
        msg.type === 'terminal-input' &&
        typeof msg.bytes === 'string' &&
        isTerminalGestureInput(msg.bytes)
      ) {
        writeCoalescer.markInteractive()
      }

      if (msg.type === 'web-ready') {
        cellBoxRef.current = readTerminalCellBox(msg)
        confirmWebReady(true)
      } else if (
        msg.type === 'pong' &&
        typeof msg.pingId === 'number' &&
        msg.pingId === pendingPingIdRef.current
      ) {
        confirmWebReady(false)
      } else if (msg.type === 'ready') {
        promises.resolveReady(typeof msg.generation === 'number' ? msg.generation : undefined)
      } else if (msg.type === 'write-parsed' && typeof msg.ackId === 'number') {
        writeCoalescer.ackParsed(
          msg.ackId,
          typeof msg.generation === 'number' ? msg.generation : undefined
        )
      } else if (msg.type === 'cell-box') {
        cellBoxRef.current = readTerminalCellBox(msg)
        if (msg.refit === true) {
          onCellBoxChange?.()
        }
      } else {
        // The pane passes fresh callbacks each render, so `props` costs no extra identity churn.
        dispatchTerminalWebViewNotification(msg, {
          ...props,
          reportEngineError,
          onTerminalInput: interactionActive ? onTerminalInput : undefined,
          onTerminalInteraction: interactionActive ? onTerminalInteraction : undefined,
          onTerminalTap: interactionActive ? onTerminalTap : undefined,
          onFileTap: interactionActive ? onFileTap : undefined,
          onOpenUrl: interactionActive ? onOpenUrl : undefined
        })
      }
    },
    [
      confirmWebReady,
      interactionActive,
      promises,
      reportEngineError,
      props,
      onTerminalInput,
      onTerminalQueryReply,
      onTerminalInteraction,
      onTerminalTap,
      onFileTap,
      onOpenUrl,
      onCellBoxChange,
      writeCoalescer
    ]
  )

  // Drop the old generation’s queue; its pre-snapshot chunks would corrupt the replacement buffer.
  const resetReadiness = useCallback(() => {
    isWebReadyRef.current = false
    pendingPingIdRef.current = null
    promises.abortReady()
    pendingMessages.clear()
    writeCoalescer.clear()
    cellBoxRef.current = null
    armWebReadyWatchdog()
  }, [armWebReadyWatchdog, pendingMessages, promises, writeCoalescer])

  const hostSettingsRef = useTerminalDocumentSettingsSync(postMessage, terminalTheme, hostSettings)

  // The document ignores a repeat of what it already shows, so one effect can resend both.
  useEffect(() => {
    postMessage({ type: 'set-font-scale', fontScale: textScale })
    postMessage({ type: 'set-font-style', fontStyle })
  }, [postMessage, textScale, fontStyle.font, fontStyle.lineHeight, fontStyle.weight])

  const fitDimensions = useCallback(
    (frame: TerminalFrame) => {
      const cell = cellBoxRef.current
      // A cell box measured at another text scale cannot authorize this grid’s fit.
      return cell && cell.fontScale === textScale && frame.width > 0 && frame.height > 0
        ? fitDimensionsFromCell(cell, frame.width, frame.height)
        : null
    },
    [textScale]
  )

  const handle = useMemo<TerminalWebViewHandle>(
    () =>
      createTerminalWebViewImperativeHandle({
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
      }),
    [
      armWebReadyWatchdog,
      engineError,
      fitDimensions,
      pingsOnForegroundRecovery,
      postMessage,
      promises,
      sendToDocument,
      terminalTheme,
      hostSettingsRef,
      textScale,
      fontStyle,
      writeCoalescer
    ]
  )

  return {
    armWebReadyWatchdog,
    clearEngineError,
    confirmWebReady,
    engineError,
    handle,
    receive,
    reportNativeEngineError,
    resetReadiness
  }
}
