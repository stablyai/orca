import { claudeTeammateTasksForRestart } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { AGENT_STATUS_HYDRATE_MAX_AGE_MS as HYDRATE_MAX_AGE_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { KeyedDeadlines } from '#shared/collections/keyed-deadlines'
import { currentSystemBootId } from '../../../system/system-boot'
import {
  type AgentExitEvidence,
  pruneAgentExits,
  serializeAgentExits
} from '../exits/agent-exit-evidence'
import { toSavedAgentPresence } from '../exits/windows-hook-agent-process'
import { type LaunchAuthority, launchAuthorityEvidence } from '../panes/launch-authority'
import { isValidPaneKey } from '../panes/pane-cache-keys'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import {
  LAST_STATUS_FILE_VERSION,
  type LastStatusFile,
  type PersistedAgentHookAuthorityCommitment,
  type PersistedAgentHookEventPayload
} from './last-status-file'
import { selectedStatusEntries } from './last-status-saved-rows'
import { authorityCommitmentsMatch } from './saved-status-validation'

/** The saved last-status document for some or all panes; the save path decides which panes. */
export class LastStatusDocument {
  /** When each saved piece passes the restart TTL and must be written out again. */
  readonly expiry = new KeyedDeadlines()

  constructor(
    private readonly parts: {
      rows: HookListenerState['lastStatusByPaneKey']
      claudeRosters: HookListenerState['claudeSubagentRosterByPaneKey']
      authority: LaunchAuthority
      exits: Map<string, AgentExitEvidence>
      placementKeepsRow: (row: EnrichedAgentHookEventPayload) => boolean
      /** The boot an unconfirmed restored turn was saved under. */
      turnBootOf: (row: EnrichedAgentHookEventPayload) => string | undefined
    }
  ) {}

  build(keys?: readonly string[], includeExits = true): LastStatusFile {
    if (!keys) {
      this.expiry.clear()
    }
    const entries: Record<string, PersistedAgentHookEventPayload> = {}
    const authorityCommitments: Record<string, PersistedAgentHookAuthorityCommitment> = {}
    const conflictedCommitments = new Set<string>()
    // Restart drops rows older than the TTL unless a placed pane still holds them.
    const ttlCutoff = Date.now() - HYDRATE_MAX_AGE_MS
    for (const [paneKey, commitment] of selectedStatusEntries(
      this.parts.authority.commitments,
      keys
    )) {
      this.expiry.set(
        `commitment\0${paneKey}`,
        commitment.observedAt >= ttlCutoff ? commitment.observedAt + HYDRATE_MAX_AGE_MS : undefined
      )
      if (commitment.observedAt >= ttlCutoff) {
        authorityCommitments[paneKey] = { ...commitment }
      }
    }
    for (const [paneKey, payload] of selectedStatusEntries(this.parts.rows, keys)) {
      // Why: never persist invalid keys (matches the hydrate-path invariant).
      if (!isValidPaneKey(paneKey)) {
        continue
      }
      const enrichedPayload = payload as EnrichedAgentHookEventPayload
      const expires = !enrichedPayload.paneSleep || enrichedPayload.providerSessionOnly
      this.expiry.set(
        `entry\0${paneKey}`,
        expires && enrichedPayload.receivedAt >= ttlCutoff
          ? enrichedPayload.receivedAt + HYDRATE_MAX_AGE_MS
          : undefined
      )
      // Journal projections must not compete with unconfirmed copies hydrated from this cache.
      if (
        enrichedPayload.structuredHost ||
        (expires &&
          enrichedPayload.receivedAt < ttlCutoff &&
          !this.parts.placementKeepsRow(enrichedPayload))
      ) {
        continue
      }
      const {
        promptInteractionKey: _promptInteractionKey,
        // Facets are stitched at publication; discard any copy that reached the map.
        programStatus: _programStatus,
        programStatusOnly: _programStatusOnly,
        waitReason: _waitReason,
        waitReasonOnly: _waitReasonOnly,
        agentIdentity: _agentIdentity,
        // Hydration restamps restoredUnconfirmed.
        restoredUnconfirmed: _restoredUnconfirmed,
        relaunched: _relaunched,
        // Observation sequences belong to this runtime.
        observation: _observation,
        // Replay provenance is runtime-only and must not survive another restart.
        isReplay: _isReplay,
        // Terminal handles belong to this runtime and cannot safely rejoin a hydrated row.
        terminalHandle: _terminalHandle,
        hostTurnRevision: _hostTurnRevision,
        // Full replies serve this runtime's run records only.
        acceptedReply: _acceptedReply,
        launchToken: _launchToken,
        // Only a shared host outlives the restart; a pane-owned claim is proven again by its hook.
        executionHost: _executionHost,
        ...persistedPayload
      } = enrichedPayload
      const launchTokenHash = this.parts.authority.tokenHashes.get(paneKey)
      const { claudeTaskWakeupPending: _pendingWakeup, ...persistedStatus } =
        persistedPayload.payload
      const turnBootId = enrichedPayload.restoredUnconfirmed
        ? this.parts.turnBootOf(enrichedPayload)
        : enrichedPayload.payload.state !== 'done' &&
            enrichedPayload.providerSession &&
            !enrichedPayload.attachedFrom &&
            !enrichedPayload.isReplay
          ? currentSystemBootId()
          : null
      entries[paneKey] = {
        ...(turnBootId ? { turnBootId } : {}),
        ...persistedPayload,
        claudeTeammateTasks:
          persistedStatus.agentType === 'claude'
            ? claudeTeammateTasksForRestart(
                this.parts.claudeRosters.get(paneKey),
                persistedStatus.subagents
              )
            : undefined,
        agentPresence: toSavedAgentPresence(persistedPayload.agentPresence),
        payload: {
          ...persistedStatus,
          // The watch ends with this runtime; only a new hook starts another.
          mainAgent: persistedStatus.mainAgent && {
            ...persistedStatus.mainAgent,
            shellEndWatched: undefined
          }
        },
        ...(launchTokenHash ? { launchTokenHash } : {}),
        ...(enrichedPayload.attachedFrom
          ? {
              // The client may end unseen, so a restart keeps its status and proves the session again.
              providerSession: undefined,
              attachedFrom: {
                ...enrichedPayload.attachedFrom,
                agentPresence: toSavedAgentPresence(enrichedPayload.attachedFrom.agentPresence)
              }
            }
          : enrichedPayload.executionHost === 'shared'
            ? { executionHost: 'shared' as const }
            : {})
      }
      const commitment = launchAuthorityEvidence(persistedPayload, launchTokenHash)
      if (commitment && !conflictedCommitments.has(paneKey)) {
        const existing = authorityCommitments[paneKey]
        if (existing && !authorityCommitmentsMatch(existing, commitment)) {
          delete authorityCommitments[paneKey]
          conflictedCommitments.add(paneKey)
        } else {
          authorityCommitments[paneKey] = { ...commitment }
        }
      }
    }
    // Panes without successor agents would otherwise retain exit evidence forever.
    if (includeExits) {
      pruneAgentExits(this.parts.exits, ttlCutoff, (paneKey) => this.parts.rows.has(paneKey))
    }
    // Runtime keeps an old exit for a live row; the saved copy keeps it only beside a saved row.
    const agentExits = includeExits
      ? serializeAgentExits(this.parts.exits).filter(
          (exit) =>
            exit.at >= ttlCutoff || exit.paneKeys.some((paneKey) => this.parts.rows.has(paneKey))
        )
      : []
    if (includeExits) {
      for (const [key, exit] of this.parts.exits) {
        this.expiry.set(
          `exit\0${key}`,
          exit.at >= ttlCutoff ? exit.at + HYDRATE_MAX_AGE_MS : undefined
        )
      }
    }
    return {
      version: LAST_STATUS_FILE_VERSION,
      entries,
      authorityCommitments,
      ...(agentExits.length > 0 ? { agentExits } : {})
    }
  }
}
