/** Running terminals the move's own list lacks: Sleep could end them, so none may go unseen. */
import {
  decodeSavedLocalPtyId,
  PTY_SESSION_ID_SEPARATOR
} from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import type { WslMoveLiveTerminal } from './wsl-move-gate-facts'
import type { WslGuestPaneForeground } from './wsl-move-guest-foreground'
import { WSL_MOVE_TERMINAL_CENSUS_ID } from './wsl-move-scope-gate'
import type { WslMovePaneFacts } from './wsl-move-terminal-gate'

const uncheckable = (paneKey: string): WslMovePaneFacts => ({
  paneKey,
  foreground: 'unverifiable',
  scrollbackBytes: 0
})

const unlisted = (
  listed: readonly WslMoveLiveTerminal[],
  live: readonly string[]
): readonly string[] =>
  live.filter((id) => !listed.some(({ ptyId }) => decodeSavedLocalPtyId(ptyId) === id))

export function unlistedWslMovePanes(
  listed: readonly WslMoveLiveTerminal[],
  live: readonly string[] | null,
  paneKeyForPty?: (ptyId: string) => string | null
): WslMovePaneFacts[] {
  return live === null
    ? [uncheckable(WSL_MOVE_TERMINAL_CENSUS_ID)]
    : unlisted(listed, live).map((id) => uncheckable(paneKeyForPty?.(id) ?? `pty:${id}`))
}

/** The part after the workspace, which would name a folder. */
const loggedId = (ptyId: string): string => ptyId.split(PTY_SESSION_ID_SEPARATOR).at(-1) ?? ''

export function wslMoveTerminalCheck(
  ptyId: string,
  windows: string,
  distro: WslGuestPaneForeground | undefined,
  result: string
): string {
  const answer = typeof distro === 'object' ? 'agent' : (distro ?? 'not-asked')
  return `${loggedId(ptyId)} windows=${windows} distro=${answer} result=${result}`
}

export function logWslMoveTerminalChecks(
  listed: readonly WslMoveLiveTerminal[],
  live: readonly string[] | null,
  checks: readonly string[]
): void {
  const missing = unlisted(listed, live ?? []).map((id) => `${loggedId(id)} result=unlisted`)
  console.info(
    `[wsl-move] Terminal check: ${listed.length} listed, ${live?.length ?? 'unknown'} live`,
    [...checks, ...missing].join('; ')
  )
}
