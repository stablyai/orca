import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionRetiredTerminalSurface } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobileTerminalPtyLookup } from '../../session-lifecycle/projection/mobile-terminal-pty-lookup'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type SessionRowTerminalsHost = {
  findPty: MobileTerminalPtyLookup['findPty']
  handleOfPty(ptyId: string): string | null
  leafPtyIdsOf(row: RuntimeMobileSessionTerminalTab): readonly string[]
  paneKeyOf(row: RuntimeMobileSessionTerminalTab): string
  getSession(worktreeId: string): WorkspaceSessionState | null
}

/** The terminal a listed row runs: its handle, and the proof clients need to retire the row with it. */
export class SessionRowTerminals {
  constructor(private readonly host: SessionRowTerminalsHost) {}

  matchingTerminal(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    handle: string,
    allowWorktreeOnlyMatch = false
  ) {
    const pty = this.host.findPty(worktreeId, tab, { allowWorktreeOnlyMatch })
    if (!pty || this.host.handleOfPty(pty.ptyId) !== handle) {
      return null
    }
    return { worktreeId, leafId: tab.leafId, ptyId: pty.ptyId, incarnationId: pty.incarnationId }
  }

  retirementProofOf(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    authorizedPty?: RuntimePtyWorktreeRecord
  ): RuntimeMobileSessionRetiredTerminalSurface | null {
    const ids = this.host.leafPtyIdsOf(tab)
    if (ids.length === 0) {
      return null
    }
    const pty = this.host.findPty(worktreeId, tab) ?? authorizedPty ?? null
    if (!pty || !ids.includes(pty.ptyId)) {
      return null
    }
    const terminal = this.host.handleOfPty(pty.ptyId)
    if (!terminal) {
      return null
    }
    const incarnationId =
      pty.incarnationId ??
      this.host.getSession(worktreeId)?.terminalPtyIncarnationsByPaneKey?.[this.host.paneKeyOf(tab)]
    return {
      parentTabId: tab.parentTabId,
      leafId: tab.leafId,
      ptyId: pty.ptyId,
      terminal,
      ...(incarnationId ? { incarnationId } : {})
    }
  }
}
