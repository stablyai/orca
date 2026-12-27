import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { isServeMintedPtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'

export function isSshOwnedPtyId(ptyId: string | null | undefined): boolean {
  return typeof ptyId === 'string' && parseAppSshPtyId(ptyId) !== null
}

// Serve/SSH ids prove runtime ownership even with renderer views; ordinary daemon @@ ids also name renderer-owned terminals and require graph membership.
export function isServeOrSshOwnedPtyId(ptyId: string | null | undefined): boolean {
  return (typeof ptyId === 'string' && isServeMintedPtySessionId(ptyId)) || isSshOwnedPtyId(ptyId)
}

export function hasServeOrSshOwnedBinding(tab: RuntimeMobileSessionTerminalTab): boolean {
  return (
    isServeOrSshOwnedPtyId(tab.ptyId) ||
    Object.values(tab.parentLayout?.ptyIdsByLeafId ?? {}).some((ptyId) =>
      isServeOrSshOwnedPtyId(ptyId)
    )
  )
}
