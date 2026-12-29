import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import type { RuntimeMobileTerminalTheme } from '../../../../src/shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  DEFAULT_PREDICTIVE_ECHO_MODE,
  DEFAULT_PREDICTIVE_ECHO_STYLE
} from '../../../../src/shared/terminal/predictive-echo/settings'
import { useTerminalPredictiveEchoSettings } from '../preferences/use-terminal-predictive-echo-settings'
import type { TerminalFontStyle } from '../preferences/terminal-font-style'
import type { ImportedTerminalFont } from '../fonts/imported-terminal-font'
import type {
  TerminalChromeColors,
  TerminalHostSettings,
  TerminalWebViewCommand
} from './terminal-webview-messages'
import { getMobilePalette, type MobilePalette } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** The selection menu's colours from the app's current scheme. */
export function terminalChromeColors(
  palette: MobilePalette = getMobilePalette()
): TerminalChromeColors {
  return {
    surface: palette.bgRaised,
    text: palette.textPrimary,
    line: palette.borderSubtle,
    pressed: palette.translucentFill,
    accent: palette.accentBlue
  }
}

// Push theme and host settings changes to a live document; init reads the latest settings from the ref.
// A ref, not a handle dependency: a new handle would make the pane drop its queued gesture input.
export function useTerminalDocumentSettingsSync(args: {
  postMessage: (msg: TerminalWebViewCommand) => void
  terminalTheme: RuntimeMobileTerminalTheme | undefined
  hostSettings: TerminalHostSettings | undefined
  interactionActive: boolean
  textScale: number
  fontStyle: TerminalFontStyle
  importedFont: ImportedTerminalFont | null
  isWebReadyRef: RefObject<boolean>
  sendToDocument: (msg: TerminalWebViewCommand) => number
}) {
  const {
    postMessage,
    terminalTheme,
    hostSettings,
    interactionActive,
    textScale,
    fontStyle,
    importedFont,
    isWebReadyRef,
    sendToDocument
  } = args
  const palette = useMobileColors()
  useEffect(() => {
    postMessage({ type: 'set-chrome', chrome: terminalChromeColors(palette) })
  }, [postMessage, palette])
  const hostSettingsRef = useRef(hostSettings)
  const terminalThemeKey = useMemo(() => JSON.stringify(terminalTheme ?? null), [terminalTheme])
  useEffect(() => {
    postMessage({ type: 'set-theme', terminalTheme })
  }, [postMessage, terminalThemeKey, terminalTheme])

  // Written during commit so an init sent right after reads the settings this render committed.
  useLayoutEffect(() => {
    hostSettingsRef.current = hostSettings
  }, [hostSettings])

  useEffect(() => {
    if (hostSettings) {
      postMessage({ type: 'set-host-settings', ...hostSettings })
    }
  }, [postMessage, hostSettings])

  // The document ignores a repeat of what it already shows, so one effect can resend both.
  useEffect(() => {
    postMessage({ type: 'set-font-scale', fontScale: textScale })
    postMessage({ type: 'set-font-style', fontStyle })
  }, [postMessage, textScale, fontStyle.font, fontStyle.lineHeight, fontStyle.weight])

  useEffect(() => {
    if (isWebReadyRef.current) {
      sendToDocument({ type: 'set-interaction-active', active: interactionActive })
    }
  }, [isWebReadyRef, sendToDocument, interactionActive])

  // The file is megabytes: it crosses once per document load, not queued and not on every readiness ping.
  const syncedImportedFontIdRef = useRef<string | null>(null)
  const syncImportedFont = useCallback(
    (font: ImportedTerminalFont | null) => {
      const id = font?.id ?? null
      if (id !== syncedImportedFontIdRef.current) {
        syncedImportedFontIdRef.current = id
        sendToDocument({ type: 'set-imported-font', font })
      }
    },
    [sendToDocument]
  )
  useEffect(() => {
    if (isWebReadyRef.current) {
      syncImportedFont(importedFont)
    }
  }, [isWebReadyRef, importedFont, syncImportedFont])

  const { mode, style } = useTerminalPredictiveEchoSettings()
  const echoRef = useRef({ mode, style })
  const predictiveDirtyRef = useRef(false)
  const lastSyncedEchoRef = useRef({
    mode: DEFAULT_PREDICTIVE_ECHO_MODE,
    style: DEFAULT_PREDICTIVE_ECHO_STYLE
  })
  useLayoutEffect(() => {
    echoRef.current = { mode, style }
  }, [mode, style])

  const syncPredictiveEcho = useCallback(
    (nextMode: typeof mode, nextStyle: typeof style) => {
      const prev = lastSyncedEchoRef.current
      if (nextMode === prev.mode && (nextMode === 'off' || nextStyle === prev.style)) {
        return
      }
      if (nextMode === 'off') {
        predictiveDirtyRef.current = false
      }
      lastSyncedEchoRef.current = { mode: nextMode, style: nextStyle }
      sendToDocument({ type: 'set-predictive-echo', mode: nextMode, style: nextStyle })
    },
    [sendToDocument]
  )

  useEffect(() => {
    if (isWebReadyRef.current) {
      syncPredictiveEcho(mode, style)
    }
  }, [isWebReadyRef, mode, style, syncPredictiveEcho])

  const resetSyncedPredictiveEcho = useCallback(() => {
    predictiveDirtyRef.current = false
    lastSyncedEchoRef.current = {
      mode: DEFAULT_PREDICTIVE_ECHO_MODE,
      style: DEFAULT_PREDICTIVE_ECHO_STYLE
    }
  }, [])

  const syncOnReady = useCallback(
    (reloaded: boolean) => {
      sendToDocument({ type: 'set-interaction-active', active: interactionActive })
      sendToDocument({ type: 'set-theme', terminalTheme })
      sendToDocument({ type: 'set-chrome', chrome: terminalChromeColors() })
      if (reloaded) {
        resetSyncedPredictiveEcho()
        syncedImportedFontIdRef.current = null
      }
      syncPredictiveEcho(echoRef.current.mode, echoRef.current.style)
      syncImportedFont(importedFont)
    },
    [
      importedFont,
      interactionActive,
      resetSyncedPredictiveEcho,
      sendToDocument,
      syncImportedFont,
      syncPredictiveEcho,
      terminalTheme
    ]
  )

  const predictiveEchoMethods = useMemo(
    () => ({
      notifyPredictiveInput(data: string, seq?: number) {
        if (echoRef.current.mode !== 'off' && isWebReadyRef.current) {
          predictiveDirtyRef.current = true
          sendToDocument({ type: 'predictive-input', data, seq })
        }
      },
      notifyPredictiveAck(seq: number) {
        if (echoRef.current.mode !== 'off' && isWebReadyRef.current) {
          sendToDocument({ type: 'predictive-ack', seq })
        }
      },
      resetPredictiveEcho() {
        if (predictiveDirtyRef.current && echoRef.current.mode !== 'off' && isWebReadyRef.current) {
          predictiveDirtyRef.current = false
          sendToDocument({ type: 'predictive-reset' })
        }
      }
    }),
    [isWebReadyRef, sendToDocument]
  )

  return { hostSettingsRef, syncOnReady, resetSyncedPredictiveEcho, predictiveEchoMethods }
}
