import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWaitBlockedReason } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalBlockedSnapshot } from '../query/runtime-terminal-agent-status-query'
import { rankWaitPermission } from './terminal-wait-detection'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { hasExplicitIdleTitle } from './tui-idle-evidence'
import { readTuiIdleHookTurn, retainedTailIncludes } from './tui-idle-hook-lane'
import type { TuiIdleHookTurn } from './tui-idle-hook-lane'
import type { HookRowSelectionOptions } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { PtyHookRows } from '../query/pty-hook-rows'
import type { AgentPromptLifecycle } from '../input/agent-prompt-lifecycles'

type TuiIdleHookTurnsHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getHandle(ptyId: string): string | undefined
  getRespawnedAt(ptyId: string): number | undefined
  getLastInputAt(ptyId: string): number | null
  getLifecycle(ptyId: string): AgentPromptLifecycle | undefined
  getBlockedSnapshot(handle: string, ptyId: string, agent: TuiAgent): RuntimeTerminalBlockedSnapshot
}

/** The turn each pane's main agent reported to the hook server, for tui-idle's hook lane. */
export class TuiIdleHookTurns {
  constructor(
    private readonly host: TuiIdleHookTurnsHost,
    private readonly hookRows: PtyHookRows
  ) {}

  read(ptyId: string, agent: TuiAgent, options?: HookRowSelectionOptions): TuiIdleHookTurn | null {
    const pty = this.host.getPty(ptyId)
    const join = this.hookRows.read(ptyId)
    if (!pty || !join) {
      return null
    }
    return readTuiIdleHookTurn({
      agent,
      ...join,
      ...options,
      connectionId: pty.connectionId,
      wslDistro: pty.wslDistro,
      launchToken: pty.launchToken,
      launchArgs: pty.launchConfig?.agentArgs,
      titleObservedAtEpochMs: pty.lastOscTitleEpochMs,
      hasExplicitIdleTitle: hasExplicitIdleTitle(pty),
      respawnedAt: this.host.getRespawnedAt(ptyId),
      lastInputAt: this.host.getLastInputAt(ptyId),
      tailIncludes: (text) => retainedTailIncludes(pty.tailBuffer, pty.tailPartialLine, text),
      resolveBlockedText: (state, row) =>
        this.resolveBlockedText(ptyId, agent, join.handles, state, row)
    })
  }

  private resolveBlockedText(
    ptyId: string,
    agent: TuiAgent,
    handles: readonly string[],
    state: 'done' | 'working' | 'permission',
    row: AgentStatusIpcPayload
  ): RuntimeTerminalWaitBlockedReason | null {
    const handle = this.host.getHandle(ptyId) ?? handles[0]
    if (!handle) {
      return null
    }
    try {
      const terminal = this.host.getBlockedSnapshot(handle, ptyId, agent)
      return rankWaitPermission(
        terminal.blockedReason,
        terminal,
        { status: state === 'done' ? 'idle' : state, updatedAt: row.receivedAt },
        this.host.getLifecycle(ptyId)
      )
    } catch {
      // A handle that no longer targets this PTY has no text to judge.
      return null
    }
  }
}
