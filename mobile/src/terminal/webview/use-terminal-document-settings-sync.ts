import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import type { RuntimeMobileTerminalTheme } from '../../../../src/shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  TerminalChromeColors,
  TerminalHostSettings,
  TerminalWebViewCommand
} from './terminal-webview-messages'
import type { UiColors } from '../../ui/theme/tokens'
import { getUiColors, useUiColors } from '../../ui/theme/use-ui-colors'

/** The selection menu's and handles' colours: Paper's menu surface and selection brand. */
export function terminalChromeColors(colors: UiColors = getUiColors()): TerminalChromeColors {
  return {
    surface: colors.popover,
    text: colors.foreground,
    line: colors.separator,
    pressed: colors.fillPressed,
    accent: colors.brand
  }
}

// Push theme and host settings changes to a live document; init reads the latest settings from the ref.
// A ref, not a handle dependency: a new handle would make the pane drop its queued gesture input.
export function useTerminalDocumentSettingsSync(
  postMessage: (msg: TerminalWebViewCommand) => void,
  terminalTheme: RuntimeMobileTerminalTheme | undefined,
  hostSettings: TerminalHostSettings | undefined
): RefObject<TerminalHostSettings | undefined> {
  const colors = useUiColors()
  useEffect(() => {
    postMessage({ type: 'set-chrome', chrome: terminalChromeColors(colors) })
  }, [postMessage, colors])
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
  return hostSettingsRef
}
