import { deriveCliWriterTopology } from './cli-writer-observation'
import {
  admitLegacyAgentStatus,
  movePaneCacheState
} from '../../../shared/agent-hook-listener/listener-state'
import { moveAgentToolCallInputs } from '../tool-events/agent-tool-input-cache'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import {
  canRegisterPaneKeyAlias,
  isOpaqueRemintedPaneKey
} from '../../../shared/workspace-layout/pane-key-alias'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { PANE_KEY_ALIASES_MAX } from './server-constants'
import type { EnrichedAgentHookEventPayload, PaneKeyAliasPersistenceListener } from './server-types'
import type { LegacyPaneKeyAliasEntry } from '../../../shared/orca-profiles/persisted-state-types'
import { isValidPaneKey } from './server-status-identity'
import { AgentHookServerAuthorityEvidence } from './server-authority-evidence'

export abstract class AgentHookServerAuthorityAliases extends AgentHookServerAuthorityEvidence {
  setPaneKeyAliasPersistenceListener(listener: PaneKeyAliasPersistenceListener | null): void {
    this.paneKeyAliasPersistenceListener = listener
  }

  resolvePaneAuthorityOwner(paneKey: string): string {
    return this.resolvePaneKeyAlias(paneKey)
  }

  protected getPersistedPaneKeyAliases(): LegacyPaneKeyAliasEntry[] {
    return Array.from(this.legacyPaneKeyAliases.entries()).flatMap(([legacyPaneKey, entry]) =>
      entry.ptyId
        ? [
            {
              ptyId: entry.ptyId,
              legacyPaneKey,
              stablePaneKey: entry.stablePaneKey,
              updatedAt: entry.updatedAt
            }
          ]
        : []
    )
  }

  protected notifyPaneKeyAliasPersistenceListener(): void {
    this.paneKeyAliasPersistenceListener?.(this.getPersistedPaneKeyAliases())
  }

  protected boundPaneKeyAliases(): void {
    while (this.legacyPaneKeyAliases.size > PANE_KEY_ALIASES_MAX) {
      // Bound memory and cleanup work for untrusted renderer aliases.
      const oldestKey = this.legacyPaneKeyAliases.keys().next().value
      if (!oldestKey) {
        break
      }
      this.legacyPaneKeyAliases.delete(oldestKey)
    }
  }

  protected getPhysicalPaneKeyForAuthority(paneKey: string, ptyId?: string, to?: string): string {
    const ownerPaneKey = this.resolvePaneKeyAlias(paneKey)
    let fallbackPaneKey = paneKey
    for (const [physicalPaneKey, entry] of this.legacyPaneKeyAliases) {
      if (ptyId && entry.ptyId === ptyId && entry.stablePaneKey === to) {
        return physicalPaneKey
      }
      if (
        entry.stablePaneKey === ownerPaneKey &&
        (!ptyId || !entry.ptyId || entry.ptyId === ptyId)
      ) {
        if (entry.authorityVerified) {
          return physicalPaneKey
        }
        fallbackPaneKey = physicalPaneKey
      }
    }
    return fallbackPaneKey
  }

  canTransferPaneAuthority(
    fromPaneKey: string,
    ptyId: string | undefined,
    ownsPty: (physicalPaneKey: string, ptyId: string) => boolean
  ): boolean {
    if (!isValidPaneKey(fromPaneKey)) {
      return false
    }
    const ownerPaneKey = this.resolvePaneKeyAlias(fromPaneKey)
    const physicalPaneKey = this.getPhysicalPaneKeyForAuthority(fromPaneKey, ptyId)
    const alias = this.legacyPaneKeyAliases.get(physicalPaneKey)
    if (ptyId) {
      return Boolean(
        (alias?.authorityVerified && alias.ptyId === ptyId) ||
        ownsPty(physicalPaneKey, ptyId) ||
        (ownerPaneKey !== physicalPaneKey && ownsPty(ownerPaneKey, ptyId))
      )
    }
    // Status does not prove PTY ownership; ID-less moves require a verified alias.
    return alias?.authorityVerified === true
  }

  registerPaneKeyAlias(
    legacyPaneKey: string,
    stablePaneKey: string,
    ptyId?: string,
    updatedAt = Date.now(),
    options?: { overwriteExisting?: boolean; authorityVerified?: boolean }
  ): void {
    const fromPaneKey = legacyPaneKey.trim()
    const toPaneKey = stablePaneKey.trim()
    if (!canRegisterPaneKeyAlias(fromPaneKey, toPaneKey)) {
      return
    }
    const existing = this.legacyPaneKeyAliases.get(fromPaneKey)
    if (existing && options?.overwriteExisting === false) {
      return
    }
    // Remint tokens lack tab identity; first ownership wins to prevent cross-tab reuse.
    if (existing && existing.stablePaneKey !== toPaneKey && isOpaqueRemintedPaneKey(fromPaneKey)) {
      return
    }
    const normalizedPtyId =
      typeof ptyId === 'string' && ptyId.trim().length > 0 ? ptyId.trim() : existing?.ptyId
    const normalizedUpdatedAt =
      Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : (existing?.updatedAt ?? Date.now())
    const authorityVerified = options?.authorityVerified ?? false
    if (
      existing &&
      existing.stablePaneKey === toPaneKey &&
      existing.ptyId === (normalizedPtyId ?? null) &&
      existing.updatedAt === normalizedUpdatedAt &&
      existing.authorityVerified === authorityVerified
    ) {
      return
    }
    this.legacyPaneKeyAliases.set(fromPaneKey, {
      stablePaneKey: toPaneKey,
      ptyId: normalizedPtyId ?? null,
      updatedAt: normalizedUpdatedAt,
      authorityVerified
    })
    this.boundPaneKeyAliases()
    if (normalizedPtyId) {
      this.notifyPaneKeyAliasPersistenceListener()
    }
  }

  /** Undoes the move `ptyId` made out of `physicalPaneKey`: its status and later posts land there again. */
  returnPaneAuthority(physicalPaneKey: string, ptyId: string): void {
    const alias = this.legacyPaneKeyAliases.get(physicalPaneKey)
    if (alias?.ptyId !== ptyId) {
      return
    }
    if (alias.stablePaneKey !== physicalPaneKey) {
      this.transferPaneAuthority(alias.stablePaneKey, physicalPaneKey, ptyId)
    }
    this.legacyPaneKeyAliases.delete(physicalPaneKey)
    this.notifyPaneKeyAliasPersistenceListener()
  }

  transferPaneAuthority(
    fromPaneKey: string,
    toPaneKey: string,
    ptyId?: string,
    updatedAt = Date.now(),
    options?: { authorityVerified?: boolean; emitStatusRowMutation?: boolean }
  ): void {
    if (!isValidPaneKey(fromPaneKey) || !isValidPaneKey(toPaneKey)) {
      return
    }
    const previousOwnerPaneKey = this.resolvePaneKeyAlias(fromPaneKey)
    const rows = this.state.lastStatusByPaneKey
    const previousStatus = rows.get(previousOwnerPaneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    // Main and the window both announce moves. The intermediate tab no longer owns a row or alias.
    if (!previousStatus && rows.has(toPaneKey)) {
      return
    }
    const requestedPtyId = ptyId?.trim()
    const physicalPaneKey = this.getPhysicalPaneKeyForAuthority(
      fromPaneKey,
      requestedPtyId,
      previousStatus ? undefined : toPaneKey
    )
    const existing = this.legacyPaneKeyAliases.get(physicalPaneKey)
    if (
      (previousOwnerPaneKey === toPaneKey && !requestedPtyId) ||
      (requestedPtyId && existing?.ptyId === requestedPtyId && existing.stablePaneKey === toPaneKey)
    ) {
      return
    }
    for (const key of [fromPaneKey, previousOwnerPaneKey, physicalPaneKey, toPaneKey]) {
      this.takeRetiredPaneRestartId(key)
    }
    const normalizedPtyId = requestedPtyId || existing?.ptyId || null
    const owner = parsePaneKey(toPaneKey)
    movePaneCacheState(this.state, previousOwnerPaneKey, toPaneKey)
    moveAgentToolCallInputs(previousOwnerPaneKey, toPaneKey)
    const movedStatus = rows.get(toPaneKey) as EnrichedAgentHookEventPayload | undefined
    if (movedStatus) {
      admitLegacyAgentStatus(
        this.state,
        'main-pane-alias-transfer',
        deriveCliWriterTopology(
          {
            ...movedStatus,
            paneKey: toPaneKey,
            tabId: owner?.tabId
          },
          previousStatus,
          this.cliWriterExecutionMatches
        ),
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
    }
    const transferredStatus = rows.get(toPaneKey) as EnrichedAgentHookEventPayload | undefined
    const hydratedLaunchTokenHash = this.hydratedLaunchTokenHashByPaneKey.get(previousOwnerPaneKey)
    if (hydratedLaunchTokenHash) {
      this.hydratedLaunchTokenHashByPaneKey.delete(previousOwnerPaneKey)
      this.hydratedLaunchTokenHashByPaneKey.set(toPaneKey, hydratedLaunchTokenHash)
    }
    const persistedAuthority = this.persistedAuthorityCommitmentsByPaneKey.get(previousOwnerPaneKey)
    if (persistedAuthority) {
      this.persistedAuthorityCommitmentsByPaneKey.delete(previousOwnerPaneKey)
      this.persistedAuthorityCommitmentsByPaneKey.set(
        toPaneKey,
        Object.freeze({
          ...persistedAuthority,
          paneKey: toPaneKey,
          ...(owner?.tabId ? { tabId: owner.tabId } : {})
        })
      )
    }
    if (this.runtimeObservedStatusPaneKeys.delete(previousOwnerPaneKey)) {
      this.runtimeObservedStatusPaneKeys.add(toPaneKey)
    }
    const restartedTokenHash =
      this.restartedStatusLaunchTokenHashByPaneKey.get(previousOwnerPaneKey)
    this.restartedStatusLaunchTokenHashByPaneKey.delete(previousOwnerPaneKey)
    this.restartedStatusLaunchTokenHashByPaneKey.delete(toPaneKey)
    if (restartedTokenHash) {
      this.restartedStatusLaunchTokenHashByPaneKey.set(toPaneKey, restartedTokenHash)
    }
    const agentExit = this.agentExitedAtByPaneKey.get(previousOwnerPaneKey)
    if (agentExit) {
      agentExit.paneKeys.add(toPaneKey)
      this.agentExitedAtByPaneKey.set(toPaneKey, agentExit)
    }
    const activeTurnCompletedAt = this.activeHookTurnCompletedAtByPaneKey.get(previousOwnerPaneKey)
    if (activeTurnCompletedAt !== undefined) {
      this.activeHookTurnCompletedAtByPaneKey.delete(previousOwnerPaneKey)
      this.activeHookTurnCompletedAtByPaneKey.set(toPaneKey, activeTurnCompletedAt)
    }
    this.programStatusFacets.move(previousOwnerPaneKey, toPaneKey)
    this.hookSilenceRechecks.move(previousOwnerPaneKey, toPaneKey)
    this.programStatusFacetRepublishes.move(previousOwnerPaneKey, toPaneKey)
    const evidenceObservedAt = this.evidenceObservedAtByPaneKey.get(previousOwnerPaneKey)
    if (evidenceObservedAt !== undefined) {
      this.evidenceObservedAtByPaneKey.delete(previousOwnerPaneKey)
      this.evidenceObservedAtByPaneKey.set(toPaneKey, evidenceObservedAt)
    }
    const authorityObservation = this.currentAuthorityObservations.get(previousOwnerPaneKey)
    if (authorityObservation) {
      this.currentAuthorityObservations.delete(previousOwnerPaneKey)
      this.currentAuthorityObservations.set(
        toPaneKey,
        Object.freeze({ ...authorityObservation, paneKey: toPaneKey, tabId: owner?.tabId })
      )
    }
    const promptDedupe = this.promptSentDedupeByPaneKey.get(previousOwnerPaneKey)
    if (promptDedupe !== undefined) {
      this.promptSentDedupeByPaneKey.delete(previousOwnerPaneKey)
      this.promptSentDedupeByPaneKey.set(toPaneKey, promptDedupe)
    }
    this.clearAssistantMessageRetry(previousOwnerPaneKey)
    if (previousOwnerPaneKey !== toPaneKey) {
      if (previousStatus && transferredStatus) {
        this.replaceTranscriptPollRow(previousStatus, transferredStatus)
      }
      this.transcriptPollScheduler.move(previousOwnerPaneKey, toPaneKey)
      this.claudeHelperKills.move(
        previousOwnerPaneKey,
        toPaneKey,
        previousStatus,
        transferredStatus
      )
      this.claudePermissionDismissals.move(previousOwnerPaneKey, toPaneKey)
      const replay = this.replayTranscriptPolls.get(previousOwnerPaneKey)
      this.replayTranscriptPolls.delete(previousOwnerPaneKey)
      this.replayTranscriptPolls.delete(toPaneKey)
      if (replay && replay.original === transferredStatus) {
        this.replayTranscriptPolls.set(toPaneKey, replay)
      }
    }
    // Detached processes keep posting the physical key; retain its mapping to the current owner.
    this.legacyPaneKeyAliases.set(physicalPaneKey, {
      stablePaneKey: toPaneKey,
      ptyId: normalizedPtyId,
      updatedAt,
      authorityVerified: options?.authorityVerified ?? true
    })
    this.boundPaneKeyAliases()
    this.closedAgentStatusPaneKeys.delete(toPaneKey)
    this.notifyPaneKeyAliasPersistenceListener()
    this.commitStatusRowMutation(
      previousStatus,
      transferredStatus,
      options?.emitStatusRowMutation !== false
    )
    if (previousStatus || persistedAuthority) {
      this.scheduleStatusPersist()
      this.notifyStatusChangeListeners()
    }
  }
}
