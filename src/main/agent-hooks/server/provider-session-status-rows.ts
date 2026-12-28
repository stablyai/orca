import { AgentStatusQueryIndex, providerSessionIndexKey } from './agent-status-query-index'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'

/** Finds status rows by tab or provider session, through an index built on first use. */
export class ProviderSessionStatusRows {
  private index: AgentStatusQueryIndex | null = null

  constructor(
    private readonly source: {
      snapshot: () => AgentStatusIpcPayload[]
      snapshotForPane: (paneKey: string) => AgentStatusIpcPayload[]
    }
  ) {}

  /** The next lookup rebuilds the index. */
  invalidate(): void {
    this.index = null
  }

  private queryIndex(): AgentStatusQueryIndex {
    if (!this.index) {
      this.index = new AgentStatusQueryIndex()
      const byPane = new Map<string, AgentStatusIpcPayload[]>()
      for (const row of this.source.snapshot()) {
        const rows = byPane.get(row.paneKey) ?? []
        rows.push(row)
        byPane.set(row.paneKey, rows)
      }
      for (const [paneKey, rows] of byPane) {
        this.index.update(paneKey, rows)
      }
    }
    return this.index
  }

  updatePane(paneKey: string): void {
    this.index?.update(paneKey, this.source.snapshotForPane(paneKey))
  }

  forTab(tabId: string): AgentStatusIpcPayload[] {
    return Array.from(this.queryIndex().byTab.get(tabId) ?? []).flatMap((key) =>
      this.source.snapshotForPane(key)
    )
  }

  forSessionId(sessionId: string): AgentStatusIpcPayload[] {
    return Array.from(this.queryIndex().bySessionId.get(sessionId) ?? []).flatMap((key) =>
      this.source.snapshotForPane(key)
    )
  }

  forSession(agent: string, session: AgentProviderSessionMetadata): AgentStatusIpcPayload[] {
    return Array.from(
      this.queryIndex().bySession.get(providerSessionIndexKey(agent, session)) ?? []
    ).flatMap((key) => this.source.snapshotForPane(key))
  }
}
