import {
  isSameAgentProcess,
  type AgentProcessIdentity,
  type AgentProcessPresence
} from '../../../shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence-probe'
import { readHostAgentProcess } from './windows-hook-agent-process'
import type { EndedProcessReconciliationOptions } from './server-cleanup'
import { paneCacheKeyMatchesTab } from './server-status-identity'
import { AgentHookServerTabCleanup } from './server-tab-cleanup'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { admitLegacyAgentStatus } from '../../../shared/agent-hook-listener/listener-state'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE as CURRENT_PRODUCER_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'

type MarkedAgent = { presence: AgentProcessPresence; process: AgentProcessIdentity }

/** Tells the terminal lifecycle of each agent end something proved, and proves the ends a
 *  command mark only suggests: Ctrl-Z and a shell nested in the agent finish commands too, so a
 *  local agent's own process answers, a stopped one counting as not gone. */
export abstract class AgentHookServerMarkedExitProof extends AgentHookServerTabCleanup {
  /** Agents a mark did not prove gone (stopped, or under a nested shell): the pane's next mark asks again. */
  private readonly aliveAfterMark = new Map<string, MarkedAgent>()

  protected override reconcileEndedProcess(
    paneKeys: Iterable<string>,
    options: EndedProcessReconciliationOptions | undefined,
    clearPane: (paneKey: string) => void
  ): { cleared: number; untouched: string[] } {
    const keys = [...paneKeys]
    // A pane being stopped or put to sleep keeps its row; its PTY's exit reports it.
    const stopping = new Set(
      keys.filter((key) => this.preservesStoppingAgent(this.paneKeyAliases.resolve(key)))
    )
    // Read before cleanup, which deletes a row that keeps no provider session.
    const local = new Set(
      keys.filter(
        (key) =>
          options?.endedLocally ||
          this.state.lastStatusByPaneKey.get(this.paneKeyAliases.resolve(key))?.connectionId ===
            null
      )
    )
    const result = super.reconcileEndedProcess(keys, options, clearPane)
    // Proof is a probe that found the process gone, the agent's own end hook, or the host finding
    // the shell alone. A mark standing where no host can prove it (SSH, WSL) may be a Ctrl-Z.
    const ended = options?.endedPresence
    for (const paneKey of ended || options?.confirmedExit === 'proven' ? keys : []) {
      const resolved = this.paneKeyAliases.resolve(paneKey)
      if (stopping.has(paneKey)) {
        continue
      }
      const now = this.state.lastStatusByPaneKey.get(resolved)?.agentPresence
      // A newer live agent owns the pane: the old one's end is not its news.
      if (
        !now?.process ||
        now.ended ||
        (ended?.process && isSameAgentProcess(now.process, ended.process))
      ) {
        this.terminalPaneLifecycle?.agentExited?.(
          resolved,
          local.has(paneKey) ? ended?.process : undefined
        )
      }
    }
    return result
  }

  /** The pane's live local agent's process its hooks reported, else, with no live agent, the one a mark left
   *  stopped: a newer agent that named none must not take an older stopped one's. */
  readPaneAgentProcess(paneKey: string): AgentProcessIdentity | null {
    const resolved = this.paneKeyAliases.resolve(paneKey)
    const row = this.state.lastStatusByPaneKey.get(resolved)
    if (row?.connectionId === null && !row.agentPresence?.ended) {
      return row.agentPresence?.process ?? null
    }
    return this.aliveAfterMark.get(resolved)?.process ?? null
  }

  /** A late proof also takes back the resume the exit's saved row kept. */
  override noteUserEndedAgent(
    paneKey: string,
    commandStartedAt?: number,
    options?: { explicitQuit?: boolean }
  ): boolean {
    if (!super.noteUserEndedAgent(paneKey, commandStartedAt, options)) {
      return false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; the shared view declares their base event type.
    const row = this.state.lastStatusByPaneKey.get(this.paneKeyAliases.resolve(paneKey)) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (row?.agentPresence?.resumeKept) {
      const { resumeKept: _kept, ...presence } = row.agentPresence
      const retired = { ...row, agentPresence: presence }
      admitLegacyAgentStatus(this.state, 'main-status-cleanup', retired, CURRENT_PRODUCER_MODE)
      this.commitStatusRowMutation(row, retired)
      this.statusPersistence.schedule()
    }
    return true
  }

  override retireProcessAuthority(
    paneKey: string,
    options?: Pick<EndedProcessReconciliationOptions, 'confirmedExit'> & { launchRetired?: true }
  ): void {
    const resolved = this.paneKeyAliases.resolve(paneKey)
    // The retirement revokes the row a later probe would read, so the process is read first.
    const row = this.state.lastStatusByPaneKey.get(resolved)
    const presence =
      options?.confirmedExit === true &&
      row?.connectionId === null &&
      this.hasVerifiableAgentProcess(resolved)
        ? row.agentPresence
        : undefined
    super.retireProcessAuthority(paneKey, options)
    const marked = presence?.process
      ? { presence, process: presence.process }
      : options?.launchRetired
        ? this.aliveAfterMark.get(resolved)
        : undefined
    if (marked) {
      void this.recordMarkedExitIfGone(resolved, marked)
    }
  }

  override clearPaneState(...args: Parameters<AgentHookServerTabCleanup['clearPaneState']>): void {
    if (args[1]?.forgetAgentExit) {
      this.aliveAfterMark.delete(this.paneKeyAliases.resolve(args[0]))
    }
    super.clearPaneState(...args)
  }

  override dropStatusEntriesByTabPrefix(tabId: string): void {
    for (const key of this.aliveAfterMark.keys()) {
      if (paneCacheKeyMatchesTab(key, tabId)) {
        this.aliveAfterMark.delete(key)
      }
    }
    super.dropStatusEntriesByTabPrefix(tabId)
  }

  private async recordMarkedExitIfGone(resolved: string, marked: MarkedAgent): Promise<void> {
    // Held while probing, so a mark landing meanwhile asks again.
    this.aliveAfterMark.set(resolved, marked)
    const verdict = await probeAgentProcessPresence(marked.process, readHostAgentProcess).catch(
      () => null
    )
    const retained = this.aliveAfterMark.get(resolved)
    // Another probe of this mark already answered, or a newer agent's mark replaced it.
    if (!retained || !isSameAgentProcess(retained.process, marked.process)) {
      return
    }
    this.aliveAfterMark.delete(resolved)
    // A newer live agent owns the pane, even one that reported no process: this end is not its news.
    const row = this.state.lastStatusByPaneKey.get(resolved)
    const now = row?.agentPresence
    if (now && !now.ended && !(now.process && isSameAgentProcess(now.process, marked.process))) {
      return
    }
    if (verdict !== 'exited') {
      // Alive, stopped (which reads as unverifiable) or unread: not proven gone.
      this.aliveAfterMark.set(resolved, marked)
    } else if (now || !row || row.providerSessionOnly) {
      // Else the row is a successor's that names no presence (OSC 7501), and stays.
      this.reconcileEndedProcessForPaneKeys([resolved], {
        preserveResumeIdentity: true,
        endedPresence: { ...marked.presence, ended: true },
        endedLocally: true
      })
    }
  }
}
