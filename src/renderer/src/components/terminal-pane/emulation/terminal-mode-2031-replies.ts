import {
  mode2031SequenceFor,
  type TerminalColorSchemeMode
} from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'

import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { notePtyMode2031Delivered } from './pty-mode-2031-delivery'

type Mode2031ReplyTransport = Pick<PtyTransport, 'isConnected' | 'sendInputImmediate' | 'getPtyId'>

function sendMode2031Reply(
  transport: Mode2031ReplyTransport,
  mode: TerminalColorSchemeMode
): boolean {
  // Send promptly so fish doesn't miss it, without flagging as a duplicate-suppressible query reply (only the grid holder pushes theme flips).
  return transport.sendInputImmediate(mode2031SequenceFor(mode), {
    suppressWhenHostOwnsQueries: false
  })
}

// Appearance updates include non-color changes; report only color-mode flips while mode 2031 remains enabled.
// A skipped report leaves lastThemeMode stale, which is what catchUpMode2031 later delivers.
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
  notePtyMode2031Delivered(ptyId, mode)
  return true
}
