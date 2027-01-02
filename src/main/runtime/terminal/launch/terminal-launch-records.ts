import type { TerminalLaunchResult } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TerminalIdentitySource } from '../identity/terminal-identity-source'
import type { DaemonLaunchNotes } from '../lifecycle/daemon-launch-note'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { seedPtyLaunchTitle } from './pty-launch-title'
import {
  recordTerminalLaunchMetadata,
  type resolveTerminalLaunchResult
} from './terminal-launch-result'

type LaunchStart = Parameters<typeof seedPtyLaunchTitle>[2]

type TerminalLaunchRecordsHost = {
  nextTitleSequence(): number
  lastCommandFinishSequence(ptyId: string): number
  setManagementTitle(pty: RuntimePtyWorktreeRecord, title: string, observedAt: number): void
  getSavedResult(ptyId: string): TerminalLaunchResult | undefined
  saveResult(ptyId: string, result: TerminalLaunchResult): void
}

/** What main notes about each terminal it launched: its agent, its title, and how the launch went. */
export class TerminalLaunchRecords {
  constructor(
    private readonly host: TerminalLaunchRecordsHost,
    private readonly identity: TerminalIdentitySource,
    private readonly launchNotes: DaemonLaunchNotes
  ) {}

  /** Read before the spawn, so a title that arrives during it outranks the launch's own. */
  startNow(): LaunchStart {
    return { sequence: this.host.nextTitleSequence(), epochMs: Date.now() }
  }

  /** Only a finish recorded since this spawn can retire it. A reused PTY id may have older marks. */
  recordCustomCli(pty: RuntimePtyWorktreeRecord, id: string | undefined, start: LaunchStart): void {
    pty.customCliLaunch =
      id && this.host.lastCommandFinishSequence(pty.ptyId) <= start.sequence ? { id } : undefined
  }

  savedResultOf(ptyId: string): TerminalLaunchResult | undefined {
    return this.host.getSavedResult(ptyId)
  }

  record(
    pty: RuntimePtyWorktreeRecord,
    result: Parameters<typeof recordTerminalLaunchMetadata>[1] & { id: string },
    launch: ReturnType<typeof resolveTerminalLaunchResult>,
    command: string | undefined,
    start: LaunchStart
  ): void {
    pty.runtimeSessionOwned = true
    const launched = recordTerminalLaunchMetadata(pty, result, launch, command, this.identity)
    if (!launch.adoptedStablePane) {
      this.recordCustomCli(pty, launch.customCliAgentId, start)
      seedPtyLaunchTitle(pty, launch.effectiveTitle, start, (title, at) =>
        this.host.setManagementTitle(pty, title, at)
      )
      this.host.saveResult(result.id, result)
    }
    this.launchNotes.watch(pty, launched)
    recordPtySurface(this.identity, pty)
  }
}
