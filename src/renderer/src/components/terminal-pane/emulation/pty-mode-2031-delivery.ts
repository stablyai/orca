import type { TerminalColorSchemeMode } from '../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'

// Pane registries die with each mount, park and reattach; the mode a PTY's subscriber was last
// told must outlive them so a re-seeded pane can tell whether it owes a catch-up report.
const deliveredModeByPtyId = new Map<string, TerminalColorSchemeMode>()

export function notePtyMode2031Delivered(
  ptyId: string | null | undefined,
  mode: TerminalColorSchemeMode
): void {
  if (ptyId) {
    deliveredModeByPtyId.set(ptyId, mode)
  }
}

export function getPtyMode2031Delivered(
  ptyId: string | null | undefined
): TerminalColorSchemeMode | undefined {
  return ptyId ? deliveredModeByPtyId.get(ptyId) : undefined
}

export function resetPtyMode2031DeliveriesForTests(): void {
  deliveredModeByPtyId.clear()
}

/** The subscriber withdrew, ended, or another viewer may have reported its own appearance. */
export function forgetPtyMode2031Delivered(ptyId: string | null | undefined): void {
  if (ptyId) {
    deliveredModeByPtyId.delete(ptyId)
  }
}
