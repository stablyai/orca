import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  mode2031SequenceFor,
  resolveTerminalColorSchemeMode,
  type TerminalColorSchemeMode
} from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import { resolveEffectiveTerminalAppearance } from '@/lib/terminal/appearance/terminal-theme'
import { terminalThemeColorSchemeMode } from '../appearance/terminal-view-attributes-publisher'

import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'

type Mode2031ReplyTransport = Pick<PtyTransport, 'isConnected' | 'sendInputImmediate' | 'getPtyId'>

/** Effective dark/light polarity of the rendered terminal palette (respecting separate light theme, custom themes, and forced colors). */
export function resolveEffectiveTerminalColorSchemeMode(
  settings: GlobalSettings | null | undefined,
  systemPrefersDark: boolean
): TerminalColorSchemeMode {
  if (!settings) {
    return resolveTerminalColorSchemeMode(settings, systemPrefersDark)
  }
  const appearance = resolveEffectiveTerminalAppearance(settings, systemPrefersDark)
  return terminalThemeColorSchemeMode(appearance.theme)
}

function sendMode2031Reply(
  transport: Mode2031ReplyTransport,
  mode: TerminalColorSchemeMode
): boolean {
  // Send replies promptly: fish can stop reading before remote batches arrive, leaking the response into shell input.
  return transport.sendInputImmediate(mode2031SequenceFor(mode))
}

// Appearance updates include non-color changes; report only color-mode flips while mode 2031 remains enabled.
export function maybePushMode2031Flip(
  paneId: number,
  mode: TerminalColorSchemeMode,
  transport: Mode2031ReplyTransport,
  paneMode2031: Map<number, boolean>,
  paneLastThemeMode: Map<number, TerminalColorSchemeMode>
): boolean {
  if (!transport.isConnected()) {
    return false
  }
  // The phone or paired desktop holding this PTY's grid reports its own appearance; catch up on release.
  const ptyId = transport.getPtyId()
  if (ptyId && getFitOverrideForPty(ptyId)) {
    return false
  }
  if (!paneMode2031.get(paneId)) {
    return false
  }
  if (paneLastThemeMode.get(paneId) === mode) {
    return false
  }
  if (!sendMode2031Reply(transport, mode)) {
    return false
  }
  paneLastThemeMode.set(paneId, mode)
  return true
}
