import { AgentHookServerMarkedExitProof } from './server-marked-exit-proof'
import type { EnrichedAgentHookEventPayload } from './server-types'

/** The rows a restart restored, and their saves. */
export abstract class AgentHookServerSavedStatus extends AgentHookServerMarkedExitProof {
  protected hydrateLastStatusFromDisk(): void {
    this.lastStatusRestore.reset()
    if (!this.statusPersistence.filePath) {
      return
    }
    this.providerRowsByTab = null
    if (this.lastStatusRestore.restore(() => this.statusPersistence.openStore())) {
      this.pruneUnplacedPanes()
      // Repairs and a migrated legacy file are saved now; an unchanged store writes nothing.
      this.statusPersistence.run()
    }
  }

  listUnconfirmedRestoredStatuses(): EnrichedAgentHookEventPayload[] {
    const rows: EnrichedAgentHookEventPayload[] = []
    for (const [paneKey, row] of this.state.lastStatusByPaneKey) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; the shared view declares their base event type.
      const enriched = row as EnrichedAgentHookEventPayload
      // Resume identity alone makes no work claim.
      if (
        enriched.restoredUnconfirmed &&
        !enriched.providerSessionOnly &&
        !this.runtimeObservedStatusPaneKeys.has(paneKey)
      ) {
        rows.push(enriched)
      }
    }
    return rows
  }

  /** Spend before starting anything. A second startup must never prompt the same cut turn again. */
  takeRebootedTurns(bootId: string): EnrichedAgentHookEventPayload[] {
    const turns = this.listUnconfirmedRestoredStatuses().filter((row) => {
      const saved = this.lastStatusRestore.turnBootOf(row)
      return saved && saved !== bootId
    })
    if (turns.length === 0) {
      return []
    }
    for (const row of turns) {
      this.lastStatusRestore.spendTurnBoot(row.paneKey)
      this.statusPersistence.markDirty(row.paneKey)
    }
    return this.flushStatusPersistSync() ? turns : []
  }

  flushStatusPersistSync(): boolean {
    return this.statusPersistence.flushSync()
  }

  _resetPromptSentDedupeForTests(): void {
    this.promptSentTelemetry.clear()
  }

  _resetConnectionTimestampWatermarksForTests(): void {
    this.connectionTimestampWatermarkById.clear()
  }
}
