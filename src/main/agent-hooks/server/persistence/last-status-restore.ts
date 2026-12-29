import {
  admitLegacyAgentStatus,
  clearLegacyAgentStatuses,
  type HookListenerState
} from '#shared/agent-hook-listener/listener-state'
import {
  seedClaudeLeadTurnFromPersistedStatus,
  seedClaudeSubagentRosterFromSnapshots
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { seedCodexStateFromSnapshot } from '#shared/agent-hook-listener/providers/codex/codex-state'
import { AGENT_STATUS_HYDRATE_MAX_AGE_MS as HYDRATE_MAX_AGE_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { AGENT_STATUS_PERSISTED_HYDRATION_MODE } from '#shared/agent-status/transport/agent-status-legacy-adapter'
import {
  type AgentExitEvidence,
  readPersistedAgentExits,
  recordAgentExit
} from '../exits/agent-exit-evidence'
import { type LaunchAuthority, launchAuthorityEvidence } from '../panes/launch-authority'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { ConnectionWatermarks } from '../rows/connection-watermarks'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import {
  LAST_STATUS_FILE_VERSION,
  type LastStatusFile,
  STATUS_FLUSH_BUSY_TIMEOUT_MS
} from './last-status-file'
import type { LastStatusStore, SavedStatus } from './last-status-store'
import {
  authorityCommitmentsMatch,
  dropHydratedIdleClaudeSubagents,
  readPersistedLaunchTokenHash,
  sanitizeHydratedEntry,
  sanitizePersistedAuthorityCommitment
} from './saved-status-validation'

/** Restores the rows, launch authority and exits an earlier runtime saved. */
export class LastStatusRestore {
  private readFailed = false
  // Hydration can republish a copy of the row. Only that same observation keeps its boot.
  private readonly turnBoots = new Map<string, { receivedAt: number; bootId: string }>()

  constructor(
    private readonly parts: {
      state: HookListenerState
      aliases: PaneKeyAliases
      authority: LaunchAuthority
      exits: Map<string, AgentExitEvidence>
      connectionWatermarks: Pick<ConnectionWatermarks, 'restore'>
      placementKeepsRow: (row: EnrichedAgentHookEventPayload) => boolean
    }
  ) {}

  /** The saved status could not be read, so a missing row proves nothing about a pane. */
  get failed(): boolean {
    return this.readFailed
  }

  turnBootOf(row: EnrichedAgentHookEventPayload): string | undefined {
    const saved = this.turnBoots.get(row.paneKey)
    return saved?.receivedAt === row.receivedAt ? saved.bootId : undefined
  }

  spendTurnBoot(paneKey: string): void {
    this.turnBoots.delete(paneKey)
  }

  reset(): void {
    this.turnBoots.clear()
    this.readFailed = false
  }

  /** Answers whether a saved status was there to restore. The store opens only after the clears,
   *  so rows from an earlier runtime are not saved as removed. */
  restore(openStore: () => LastStatusStore | null): boolean {
    // Repeated hydration must not merge state from an earlier runtime.
    clearLegacyAgentStatuses(this.parts.state)
    this.parts.authority.clearCommitments()
    const store = openStore()
    let saved: SavedStatus | undefined
    try {
      saved = store?.read(STATUS_FLUSH_BUSY_TIMEOUT_MS)
    } catch (err) {
      // Status is a restart cache; an unreadable store degrades to empty hydration + one warn.
      // The store then stays read-only for this session, so rows it never read survive.
      console.warn('[agent-hooks] failed to read saved agent status:', err)
      this.readFailed = true
      return false
    }
    if (!store || !saved) {
      return false
    }
    if (saved.source === 'legacy') {
      if (this.admit(saved.document)) {
        // Only an admitted file is recorded as imported, once rows holding it commit.
        store.confirmLegacyImport()
      } else {
        // A rejected file must not stand in for the rows: drop it and restore those instead.
        store.rejectLegacy()
        const rows = store.readRows()
        if (rows) {
          this.admit(rows.document)
        }
      }
    } else {
      this.admit(saved.document)
    }
    return true
  }

  /** False when the document is rejected whole; nothing from it is admitted then. */
  private admit(parsed: unknown): boolean {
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
      const resolvedPaneKey = this.parts.aliases.resolve(paneKey)
      const rawResolvedEntry =
        resolvedPaneKey === paneKey || typeof rawEntry !== 'object' || rawEntry === null
          ? rawEntry
          : { ...(rawEntry as Record<string, unknown>), paneKey: resolvedPaneKey }
      const entry = sanitizeHydratedEntry(resolvedPaneKey, rawResolvedEntry)
      const pastTtl = entry !== null && !entry.paneSleep && entry.receivedAt < ttlCutoff
      // A placed pane's idle agent outlives the TTL; its launch authority expires with it.
      if (entry && (!pastTtl || this.parts.placementKeepsRow(entry))) {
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
          this.parts.authority.tokenHashes.set(resolvedPaneKey, launchTokenHash)
          const evidence = launchAuthorityEvidence(entry, launchTokenHash)
          if (evidence) {
            this.parts.authority.commitments.set(resolvedPaneKey, evidence)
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
            this.turnBoots.set(entry.paneKey, {
              receivedAt: entry.receivedAt,
              bootId: rawResolvedEntry.turnBootId
            })
          }
        }
        admitLegacyAgentStatus(
          this.parts.state,
          'main-status-hydration',
          entry,
          AGENT_STATUS_PERSISTED_HYDRATION_MODE
        )
        if (entry.connectionId) {
          this.parts.connectionWatermarks.restore(entry.connectionId, entry.receivedAt)
        }
        // Seed child hierarchy now; provider reconciliation removes stale entries.
        if (entry.payload.agentType === 'codex') {
          seedCodexStateFromSnapshot(this.parts.state, resolvedPaneKey, entry.payload)
        } else if (entry.payload.agentType === 'claude') {
          seedClaudeLeadTurnFromPersistedStatus(this.parts.state, resolvedPaneKey, entry)
          if (entry.payload.subagents) {
            seedClaudeSubagentRosterFromSnapshots(
              this.parts.state,
              resolvedPaneKey,
              entry.payload.subagents,
              rawEntry.claudeTeammateTasks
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
          this.parts.state.lastStatusByPaneKey.has(this.parts.aliases.resolve(key))
        )
      ) {
        recordAgentExit(this.parts.exits, exit.paneKeys, exit, exit.at)
      }
    }
    for (const [paneKey, rawCommitment] of Object.entries(file.authorityCommitments ?? {})) {
      const resolvedPaneKey = this.parts.aliases.resolve(paneKey)
      const commitment = sanitizePersistedAuthorityCommitment(resolvedPaneKey, rawCommitment)
      if (!commitment || commitment.observedAt < ttlCutoff) {
        dropped += 1
        continue
      }
      const existing = this.parts.authority.commitments.get(resolvedPaneKey)
      if (existing && !authorityCommitmentsMatch(existing, commitment)) {
        this.parts.authority.commitments.delete(resolvedPaneKey)
        this.parts.authority.tokenHashes.delete(resolvedPaneKey)
        dropped += 1
        continue
      }
      this.parts.authority.commitments.set(resolvedPaneKey, commitment)
      this.parts.authority.tokenHashes.set(resolvedPaneKey, commitment.launchTokenHash)
    }
    if (dropped > 0) {
      console.warn(
        `[agent-hooks] last-status hydrate dropped ${dropped} entries (kept ${hydrated})`
      )
    }
    return true
  }
}
