import { AGENT_STATUS_HYDRATE_MAX_AGE_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPresenceChecks } from '../exits/agent-presence-checks'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneStatusTeardown } from '../panes/pane-status-teardown'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { RuntimeObservedPanes } from '../rows/runtime-observed-panes'
import type { StatusRowRemoval } from '../rows/status-row-removal'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { HookServerRun } from '../transport/hook-server-run'
import type { LastStatusRestore } from './last-status-restore'
import type { StatusPersistence } from './status-persistence'

/** The rows a restart restored, until the workspace and their agents confirm or refute them. */
export class RestoredStatus {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get' | 'entries'>
      restore: Pick<LastStatusRestore, 'reset' | 'restore' | 'turnBootOf' | 'spendTurnBoot'>
      persistence: Pick<
        StatusPersistence,
        'filePath' | 'openStore' | 'run' | 'markDirty' | 'flushSync'
      >
      terminals: Pick<TerminalPaneHost, 'lifecycle'>
      observedPanes: Pick<RuntimeObservedPanes, 'has'>
      removal: Pick<StatusRowRemoval, 'drop'>
      teardown: Pick<PaneStatusTeardown, 'retire'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      run: Pick<HookServerRun, 'statusHooksEnabled' | 'generation'>
      ownerLoaded: () => Promise<void>
      checkPresence: AgentPresenceChecks['check']
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
    }
  ) {}

  /** Reads the saved status back, unless this server keeps none. */
  hydrate(): void {
    this.parts.restore.reset()
    if (!this.parts.persistence.filePath) {
      return
    }
    if (this.parts.restore.restore(() => this.parts.persistence.openStore())) {
      this.pruneUnplaced()
      // Repairs and a migrated legacy file are saved now; an unchanged store writes nothing.
      this.parts.persistence.run()
    }
  }

  /** Reconcile saved rows once the workspace can answer which panes still exist. */
  pruneUnplaced(): void {
    const ttlCutoff = Date.now() - AGENT_STATUS_HYDRATE_MAX_AGE_MS
    for (const [paneKey, row] of this.parts.rows.entries()) {
      // Unknown placement keeps a live row; an unsaved one is gone at the next restart anyway.
      if (this.parts.terminals.lifecycle?.isPlaced(row) !== false) {
        continue
      }
      if (row.paneSleep) {
        this.parts.teardown.retire(paneKey)
        this.parts.subscribers.emitPaneCleared({ paneKey })
      } else if (row.receivedAt < ttlCutoff && !row.structuredHost) {
        this.parts.removal.drop(paneKey, { preserveResumeIdentity: false })
      } else if (
        row.payload.state === 'done' &&
        row.payload.agentType &&
        row.payload.agentType !== 'unknown' &&
        row.connectionId === null &&
        !row.structuredHost &&
        !row.providerSessionOnly &&
        !this.parts.observedPanes.has(paneKey) &&
        parsePaneKey(paneKey)
      ) {
        // A sibling PTY can keep the tab live after this leaf vanished. Keep its resume identity.
        this.parts.removal.drop(paneKey)
      }
    }
  }

  /** Rows no live report backs: hydrated ones, and unfinished work replayed from the offline spool. */
  listUnconfirmed(): EnrichedAgentHookEventPayload[] {
    const rows: EnrichedAgentHookEventPayload[] = []
    for (const [paneKey, row] of this.parts.rows.entries()) {
      // Resume identity alone makes no work claim.
      if (
        (row.restoredUnconfirmed || row.isReplay) &&
        !row.providerSessionOnly &&
        !this.parts.observedPanes.has(paneKey)
      ) {
        rows.push(row)
      }
    }
    return rows
  }

  /** Spend before starting anything. A second startup must never prompt the same cut turn again. */
  takeRebootedTurns(bootId: string): EnrichedAgentHookEventPayload[] {
    const turns = this.listUnconfirmed().filter((row) => {
      const saved = this.parts.restore.turnBootOf(row)
      return saved && saved !== bootId
    })
    if (turns.length === 0) {
      return []
    }
    for (const row of turns) {
      this.parts.restore.spendTurnBoot(row.paneKey)
      this.parts.persistence.markDirty(row.paneKey)
    }
    return this.parts.persistence.flushSync() ? turns : []
  }

  /** The last report of this pane's local agent, restored from disk or replayed from the offline
   *  spool. A report naming its process counts only while that process runs. */
  async agentStatus(
    paneKey: string
  ): Promise<Pick<ParsedAgentStatusPayload, 'state' | 'mainAgent' | 'sessionBoundary'> | null> {
    if (!this.parts.run.statusHooksEnabled) {
      return null
    }
    const { generation } = this.parts.run
    await this.parts.ownerLoaded()
    const resolved = this.parts.aliases.resolve(paneKey)
    const row = this.parts.rows.get(resolved)
    // A terminal report after an exit keeps the retired record only as metadata, not as its author.
    const retired = row?.agentPresence?.ended === true
    if (!row || row.connectionId !== null || (retired && row.providerSessionOnly)) {
      return null
    }
    if (
      !retired &&
      row.agentPresence?.process &&
      (await this.parts.checkPresence(resolved)) !== 'live'
    ) {
      return null
    }
    // Each await may have seen hooks turned off or a newer report replace this one.
    return this.parts.run.generation === generation && this.parts.rows.get(resolved) === row
      ? row.payload
      : null
  }
}
