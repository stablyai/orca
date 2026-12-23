import {
  admitLegacyAgentStatus,
  clearLegacyAgentStatuses
} from '../../../shared/agent-hook-listener/listener-state'
import {
  seedClaudeLeadTurnFromPersistedStatus,
  seedClaudeSubagentRosterFromSnapshots
} from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { seedCodexStateFromSnapshot } from '../../../shared/agent-hook-listener/providers/codex/codex-state'
import { AGENT_STATUS_PERSISTED_HYDRATION_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import { AGENT_STATUS_HYDRATE_MAX_AGE_MS as HYDRATE_MAX_AGE_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { LAST_STATUS_FILE_VERSION, STATUS_FLUSH_BUSY_TIMEOUT_MS } from './server-constants'
import type { SavedStatus } from './last-status-store'
import type { EnrichedAgentHookEventPayload, LastStatusFile } from './server-types'
import {
  authorityCommitmentsMatch,
  dropHydratedIdleClaudeSubagents,
  readPersistedLaunchTokenHash,
  sanitizeHydratedEntry,
  sanitizePersistedAuthorityCommitment
} from './server-persistence-validation'
import { AgentHookServerMarkedExitProof } from './server-marked-exit-proof'
import { readPersistedAgentExits, recordAgentExit } from './agent-exit-evidence'

export abstract class AgentHookServerHydration extends AgentHookServerMarkedExitProof {
  /** The saved status could not be read, so a missing row proves nothing about a pane. */
  protected statusHydrationFailed = false
  // Hydration can republish a copy of the row. Only that same observation keeps its boot.
  protected readonly restoredTurnBoots = new Map<string, { receivedAt: number; bootId: string }>()

  protected restoredTurnBoot(row: EnrichedAgentHookEventPayload): string | undefined {
    const saved = this.restoredTurnBoots.get(row.paneKey)
    return saved?.receivedAt === row.receivedAt ? saved.bootId : undefined
  }

  protected hydrateLastStatusFromDisk(): void {
    this.restoredTurnBoots.clear()
    this.statusHydrationFailed = false
    if (!this.lastStatusFilePath) {
      return
    }
    // Repeated hydration must not merge state from an earlier runtime.
    this.providerRowsByTab = null
    clearLegacyAgentStatuses(this.state)
    this.hydratedLaunchTokenHashByPaneKey.clear()
    this.persistedAuthorityCommitmentsByPaneKey.clear()
    const store = this.getStatusStore()
    let saved: SavedStatus | undefined
    try {
      saved = store?.read(STATUS_FLUSH_BUSY_TIMEOUT_MS)
    } catch (err) {
      // Status is a restart cache; an unreadable store degrades to empty hydration + one warn.
      // The store then stays read-only for this session, so rows it never read survive.
      console.warn('[agent-hooks] failed to read saved agent status:', err)
      this.statusHydrationFailed = true
      return
    }
    if (!store || !saved) {
      return
    }
    if (saved.source === 'legacy') {
      if (this.admitSavedStatus(saved.document)) {
        // Only an admitted file is recorded as imported, once rows holding it commit.
        store.confirmLegacyImport()
      } else {
        // A rejected file must not stand in for the rows: drop it and restore those instead.
        store.rejectLegacy()
        const rows = store.readRows()
        if (rows) {
          this.admitSavedStatus(rows.document)
        }
      }
    } else {
      this.admitSavedStatus(saved.document)
    }
    this.pruneUnplacedPanes()
    // Repairs and a migrated legacy file are saved now; an unchanged store writes nothing.
    this.runStatusPersist()
  }

  /** False when the document is rejected whole; nothing from it is admitted then. */
  private admitSavedStatus(parsed: unknown): boolean {
    if (typeof parsed !== 'object' || parsed === null) {
      console.warn('[agent-hooks] last-status file is not an object; ignoring')
      return false
    }
    const file = parsed as Partial<LastStatusFile>
    if (file.version !== LAST_STATUS_FILE_VERSION) {
      console.warn(
        `[agent-hooks] last-status file version mismatch (${String(
          file.version
        )} != ${LAST_STATUS_FILE_VERSION}); ignoring`
      )
      return false
    }
    const entries = file.entries
    if (typeof entries !== 'object' || entries === null) {
      console.warn('[agent-hooks] last-status file entries missing or wrong shape; ignoring')
      return false
    }
    let hydrated = 0
    let dropped = 0
    const ttlCutoff = Date.now() - HYDRATE_MAX_AGE_MS
    for (const [paneKey, rawEntry] of Object.entries(entries)) {
      const resolvedPaneKey = this.resolvePaneKeyAlias(paneKey)
      const rawResolvedEntry =
        resolvedPaneKey === paneKey || typeof rawEntry !== 'object' || rawEntry === null
          ? rawEntry
          : { ...(rawEntry as Record<string, unknown>), paneKey: resolvedPaneKey }
      const entry = sanitizeHydratedEntry(resolvedPaneKey, rawResolvedEntry)
      const pastTtl = entry !== null && !entry.paneSleep && entry.receivedAt < ttlCutoff
      // A placed pane's idle agent outlives the TTL; its launch authority expires with it.
      if (entry && (!pastTtl || this.placementKeepsRow(entry))) {
        // A shared host still runs this conversation after the restart.
        if (
          entry.providerSession &&
          typeof rawResolvedEntry === 'object' &&
          rawResolvedEntry !== null &&
          'executionHost' in rawResolvedEntry &&
          rawResolvedEntry.executionHost === 'shared'
        ) {
          entry.executionHost = 'shared'
        }
        const launchTokenHash = pastTtl ? null : readPersistedLaunchTokenHash(rawResolvedEntry)
        if (launchTokenHash) {
          this.hydratedLaunchTokenHashByPaneKey.set(resolvedPaneKey, launchTokenHash)
          const evidence = this.toAuthorityEvidence(entry, launchTokenHash)
          if (evidence) {
            this.persistedAuthorityCommitmentsByPaneKey.set(resolvedPaneKey, evidence)
          }
        }
        const hydratedPayload = dropHydratedIdleClaudeSubagents(entry.payload)
        if (hydratedPayload !== entry.payload) {
          entry.payload = hydratedPayload
        }
        if (entry.payload.state !== 'done') {
          // Completion may have occurred offline; restored work needs confirmation.
          entry.restoredUnconfirmed = true
          if (
            !pastTtl &&
            typeof rawResolvedEntry === 'object' &&
            rawResolvedEntry !== null &&
            'turnBootId' in rawResolvedEntry &&
            typeof rawResolvedEntry.turnBootId === 'string'
          ) {
            this.restoredTurnBoots.set(entry.paneKey, {
              receivedAt: entry.receivedAt,
              bootId: rawResolvedEntry.turnBootId
            })
          }
        }
        admitLegacyAgentStatus(
          this.state,
          'main-status-hydration',
          entry,
          AGENT_STATUS_PERSISTED_HYDRATION_MODE
        )
        if (entry.connectionId) {
          // Seed ordering from disk even if the wall clock moved backward.
          const previousWatermark = this.connectionTimestampWatermarkById.get(entry.connectionId)
          this.connectionTimestampWatermarkById.set(
            entry.connectionId,
            Math.max(previousWatermark ?? -1, entry.receivedAt)
          )
        }
        // Seed child hierarchy now; provider reconciliation removes stale entries.
        if (entry.payload.agentType === 'codex') {
          seedCodexStateFromSnapshot(this.state, resolvedPaneKey, entry.payload)
        } else if (entry.payload.agentType === 'claude') {
          seedClaudeLeadTurnFromPersistedStatus(this.state, resolvedPaneKey, entry)
          if (entry.payload.subagents) {
            seedClaudeSubagentRosterFromSnapshots(
              this.state,
              resolvedPaneKey,
              entry.payload.subagents
            )
          }
        }
        hydrated += 1
      } else {
        dropped += 1
      }
    }
    for (const exit of readPersistedAgentExits(file.agentExits, -Infinity)) {
      // A row kept past the TTL keeps its exit, or the pane would read as live again.
      if (
        exit.at >= ttlCutoff ||
        exit.paneKeys.some((key) =>
          this.state.lastStatusByPaneKey.has(this.resolvePaneKeyAlias(key))
        )
      ) {
        recordAgentExit(this.agentExitedAtByPaneKey, exit.paneKeys, exit, exit.at)
      }
    }
    for (const [paneKey, rawCommitment] of Object.entries(file.authorityCommitments ?? {})) {
      const resolvedPaneKey = this.resolvePaneKeyAlias(paneKey)
      const commitment = sanitizePersistedAuthorityCommitment(resolvedPaneKey, rawCommitment)
      if (!commitment || commitment.observedAt < ttlCutoff) {
        dropped += 1
        continue
      }
      const existing = this.persistedAuthorityCommitmentsByPaneKey.get(resolvedPaneKey)
      if (existing && !authorityCommitmentsMatch(existing, commitment)) {
        this.persistedAuthorityCommitmentsByPaneKey.delete(resolvedPaneKey)
        this.hydratedLaunchTokenHashByPaneKey.delete(resolvedPaneKey)
        dropped += 1
        continue
      }
      this.persistedAuthorityCommitmentsByPaneKey.set(resolvedPaneKey, commitment)
      this.hydratedLaunchTokenHashByPaneKey.set(resolvedPaneKey, commitment.launchTokenHash)
    }
    if (dropped > 0) {
      console.warn(
        `[agent-hooks] last-status hydrate dropped ${dropped} entries (kept ${hydrated})`
      )
    }
    return true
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
}
