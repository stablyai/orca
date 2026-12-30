import { createHash } from 'node:crypto'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { movePaneEntry, RevisionedMap } from '../persistence/revisioned-map'
import { authorityCommitmentsMatch } from '../persistence/saved-status-validation'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

export type AgentHookAuthorityEvidence = Readonly<{
  paneKey: string
  launchTokenHash: string
  connectionId: string | null
  tabId?: string
  worktreeId?: string
  observedAt: number
}>

export type AgentHookAuthorityAttestation = Readonly<{
  paneKey: string
  source: 'current_hook' | 'hydrated_commitment'
}>

export function launchAuthorityEvidence(
  payload: AgentHookEventPayload | EnrichedAgentHookEventPayload,
  launchTokenHashOverride?: string
): AgentHookAuthorityEvidence | null {
  const launchToken = payload.launchToken?.trim()
  const launchTokenHash =
    launchTokenHashOverride ??
    (launchToken ? createHash('sha256').update(launchToken).digest('hex') : null)
  if (!launchTokenHash) {
    return null
  }
  return Object.freeze({
    paneKey: payload.paneKey,
    launchTokenHash,
    connectionId: payload.connectionId,
    ...(payload.tabId ? { tabId: payload.tabId } : {}),
    ...(payload.worktreeId ? { worktreeId: payload.worktreeId } : {}),
    observedAt: 'receivedAt' in payload ? payload.receivedAt : Date.now()
  })
}

/** Which launch each pane's status belongs to: what was saved, and what this runtime heard. */
export class LaunchAuthority {
  // Revisions bypass save throttling to preserve replay fencing after a crash.
  readonly tokenHashes: RevisionedMap<string, string>
  readonly commitments: RevisionedMap<string, AgentHookAuthorityEvidence>
  /** Heard by this runtime, not restored. */
  private readonly observed = new Map<string, AgentHookAuthorityEvidence>()
  private restoredCommitments: readonly AgentHookAuthorityEvidence[] = Object.freeze([])
  private revokedCommitments = new WeakSet<AgentHookAuthorityEvidence>()

  constructor(
    private readonly rows: HookListenerState['lastStatusByPaneKey'],
    private readonly resolvePaneKey: (paneKey: string) => string,
    savesChanges: () => boolean
  ) {
    this.tokenHashes = new RevisionedMap(savesChanges)
    this.commitments = new RevisionedMap(savesChanges)
  }

  get restored(): readonly AgentHookAuthorityEvidence[] {
    return this.restoredCommitments
  }

  attest(candidate: {
    paneKey: string
    launchTokenHash: string
    connectionId: string | null
    terminalProvenance: 'current_runtime' | 'restored'
  }): AgentHookAuthorityAttestation | null {
    const paneKey = this.resolvePaneKey(candidate.paneKey)
    const matchesCandidate = (entry: AgentHookAuthorityEvidence): boolean =>
      entry.launchTokenHash === candidate.launchTokenHash &&
      entry.connectionId === candidate.connectionId
    const commitments = this.restoredCommitments.filter(
      (entry) => matchesCandidate(entry) && !this.revokedCommitments.has(entry)
    )
    const current = Array.from(this.observed.values())
    const observations = current.filter(matchesCandidate)
    const paneObservations = current.filter(
      (entry) => this.resolvePaneKey(entry.paneKey) === paneKey
    )
    const hasUniqueCurrentObservation =
      observations.length === 1 &&
      paneObservations.length === 1 &&
      this.resolvePaneKey(observations[0]!.paneKey) === paneKey
    if (candidate.terminalProvenance === 'current_runtime') {
      return hasUniqueCurrentObservation ? Object.freeze({ paneKey, source: 'current_hook' }) : null
    }
    if (commitments.length !== 1 || this.resolvePaneKey(commitments[0]!.paneKey) !== paneKey) {
      return null
    }
    if (observations.length === 0 && paneObservations.length === 0) {
      return Object.freeze({ paneKey, source: 'hydrated_commitment' })
    }
    if (!hasUniqueCurrentObservation) {
      return null
    }
    return Object.freeze({ paneKey, source: 'current_hook' })
  }

  captureRestored(): void {
    this.revokedCommitments = new WeakSet()
    for (const entry of this.rows.values()) {
      const evidence = launchAuthorityEvidence(
        entry as EnrichedAgentHookEventPayload,
        this.tokenHashes.get(entry.paneKey)
      )
      if (evidence && !this.commitments.has(entry.paneKey)) {
        this.commitments.set(entry.paneKey, evidence)
      }
    }
    this.restoredCommitments = Object.freeze(Array.from(this.commitments.values()))
  }

  observe(payload: AgentHookEventPayload): void {
    const evidence = launchAuthorityEvidence(payload)
    if (evidence) {
      this.observed.set(evidence.paneKey, evidence)
      // Why: the revision feeds the urgent-persist fingerprint; bumping it for an unchanged
      // authority (only observedAt moved) rewrote last-status.json on every hook event.
      this.commitments.setIfChanged(evidence.paneKey, evidence, authorityCommitmentsMatch)
      this.tokenHashes.setIfChanged(evidence.paneKey, evidence.launchTokenHash)
    }
  }

  revokeRestored(paneKeys: ReadonlySet<string>): boolean {
    let changed = false
    for (const commitment of this.restoredCommitments) {
      if (
        paneKeys.has(commitment.paneKey) ||
        paneKeys.has(this.resolvePaneKey(commitment.paneKey))
      ) {
        this.revokedCommitments.add(commitment)
        changed = true
      }
    }
    for (const paneKey of paneKeys) {
      const resolvedPaneKey = this.resolvePaneKey(paneKey)
      changed = this.tokenHashes.delete(paneKey) || changed
      changed = this.tokenHashes.delete(resolvedPaneKey) || changed
      changed = this.commitments.delete(paneKey) || changed
      changed = this.commitments.delete(resolvedPaneKey) || changed
    }
    return changed
  }

  /** The startup snapshot may outlive its replaced map entry; revoke only the removed owner. */
  revokeRestoredWhere(owned: (commitment: AgentHookAuthorityEvidence) => boolean): void {
    for (const commitment of this.restoredCommitments) {
      if (owned(commitment)) {
        this.revokedCommitments.add(commitment)
      }
    }
  }

  forgetCommitment(paneKey: string): void {
    this.commitments.delete(paneKey)
    this.tokenHashes.delete(paneKey)
  }

  /** Answers whether any saved authority left `from`. */
  moveCommitment(
    from: string,
    toPaneKey: string,
    tabId: string | undefined,
    sourceHasRow: boolean
  ): boolean {
    // A destination's own launch evidence must stay together when the source has no row.
    const keepAuthority =
      from !== toPaneKey &&
      !sourceHasRow &&
      (this.commitments.has(toPaneKey) || this.tokenHashes.has(toPaneKey))
    const token = movePaneEntry(this.tokenHashes, from, toPaneKey, !keepAuthority)
    const commitment = this.commitments.get(from)
    if (commitment) {
      this.commitments.delete(from)
      if (!keepAuthority) {
        this.commitments.set(toPaneKey, Object.freeze({ ...commitment, paneKey: toPaneKey, tabId }))
      }
    }
    return Boolean(commitment || token)
  }

  /** Its pane moved to another workspace, whose removal now ends it. */
  refile(paneKey: string, worktreeId: string): boolean {
    const own = (entry: AgentHookAuthorityEvidence) =>
      this.resolvePaneKey(entry.paneKey) === paneKey
    this.restoredCommitments = Object.freeze(
      this.restoredCommitments.map((entry) =>
        own(entry) && !this.revokedCommitments.has(entry)
          ? Object.freeze({ ...entry, worktreeId })
          : entry
      )
    )
    const observation = this.observed.get(paneKey)
    if (observation) {
      this.observed.set(paneKey, Object.freeze({ ...observation, worktreeId }))
    }
    const commitment = this.commitments.get(paneKey)
    if (commitment) {
      this.commitments.set(paneKey, Object.freeze({ ...commitment, worktreeId }))
    }
    return Boolean(commitment)
  }

  observationOf(paneKey: string): AgentHookAuthorityEvidence | undefined {
    return this.observed.get(paneKey)
  }

  /** Puts back an observation its pane's cleanup forgot. */
  keepObservation(evidence: AgentHookAuthorityEvidence, paneKey: string): void {
    this.observed.set(paneKey, evidence)
  }

  forgetObservation(paneKey: string): void {
    this.observed.delete(paneKey)
  }

  moveObservation(from: string, toPaneKey: string, tabId: string | undefined): void {
    const observation = this.observed.get(from)
    if (observation) {
      this.observed.delete(from)
      this.observed.set(toPaneKey, Object.freeze({ ...observation, paneKey: toPaneKey, tabId }))
    }
  }

  /** What changed since the last save; `markSaved` forgets it. */
  get dirtyPaneKeys(): string[] {
    return [...this.tokenHashes.dirtyKeys, ...this.commitments.dirtyKeys]
  }

  /** Revision counters avoid per-event hashing or serialization. */
  get revision(): string {
    return `${this.tokenHashes.revision}:${this.commitments.revision}`
  }

  markSaved(): void {
    this.tokenHashes.dirtyKeys.clear()
    this.commitments.dirtyKeys.clear()
  }

  clearCommitments(): void {
    this.tokenHashes.clear()
    this.commitments.clear()
  }

  clear(): void {
    this.restoredCommitments = Object.freeze([])
    this.clearCommitments()
    this.revokedCommitments = new WeakSet()
    this.observed.clear()
  }
}
