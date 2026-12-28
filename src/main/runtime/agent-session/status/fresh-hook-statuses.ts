import type { PtyHookRows } from '../../terminal/query/pty-hook-rows'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import {
  selectFreshExplicitAgentStatus,
  type HookRowSelectionOptions,
  type RestoredShellsReading
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'

export type FreshHookStatus = ReturnType<typeof selectFreshExplicitAgentStatus>

export type FreshHookStatusesHost = {
  /** A dialog from before a restart may still stand on this terminal's screen. */
  restoredDialogMayStand(ptyId: string): boolean
  /** Whether this terminal's screen still lists background shells from before a restart. */
  readBackgroundShells(ptyId: string): RestoredShellsReading
  /** Rows no newer than this belong to the process before a respawn. */
  getRespawnedAt(ptyId: string): number | undefined
  /** The handle the terminal gets its mail under. */
  getMailHandle(ptyId: string): string | undefined
}

/** What an agent's own hooks last said about a terminal, while that is recent enough to trust. */
export class FreshHookStatuses {
  constructor(
    private readonly host: FreshHookStatusesHost,
    private readonly records: Pick<TerminalRecords, 'ptysById'>,
    private readonly hookRows: PtyHookRows
  ) {}

  ofHandle(handle: string, ptyId: string, options?: HookRowSelectionOptions): FreshHookStatus {
    const join = this.hookRows.read(ptyId, handle)
    return join
      ? selectFreshExplicitAgentStatus(
          {
            ...join,
            screenMayHoldDialog: () => this.host.restoredDialogMayStand(ptyId),
            readBackgroundShells: () => this.host.readBackgroundShells(ptyId)
          },
          options
        )
      : null
  }

  ofCurrentProcess(
    handle: string,
    ptyId: string,
    options?: HookRowSelectionOptions
  ): FreshHookStatus {
    const status = this.ofHandle(handle, ptyId, options)
    const respawnedAt = this.host.getRespawnedAt(ptyId)
    return status && (respawnedAt === undefined || status.updatedAt > respawnedAt) ? status : null
  }

  reportsTurns(ptyId: string): boolean {
    return this.ofMailTerminal(ptyId) !== null
  }

  /** By the fresh hook row, unless a real idle title came later; without a row, by the title. */
  runningTurnStart(ptyId: string): number | null {
    const pty = this.records.ptysById.get(ptyId)
    const hook = this.ofMailTerminal(ptyId)
    if (hook) {
      const restedSince =
        pty?.lastAgentStatus === 'idle' &&
        (pty.lastAgentStatusStartedAtEpochMs ?? 0) > hook.updatedAt
      return restedSince ? null : hook.mainAgentWorkingStartedAt
    }
    return pty?.lastAgentStatus === 'working'
      ? (pty.lastAgentStatusWorkingStartedAtEpochMs ?? null)
      : null
  }

  private ofMailTerminal(ptyId: string): FreshHookStatus {
    const handle = this.host.getMailHandle(ptyId)
    return handle ? this.ofHandle(handle, ptyId) : null
  }
}
