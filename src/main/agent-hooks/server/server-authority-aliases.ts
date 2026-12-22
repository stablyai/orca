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
    const from = this.resolvePaneKeyAlias(fromPaneKey)
    const rows = this.state.lastStatusByPaneKey
    const previousStatus = rows.get(from) as EnrichedAgentHookEventPayload | undefined
    const requestedPtyId = ptyId?.trim()
    const physicalPaneKey = this.getPhysicalPaneKeyForAuthority(
      fromPaneKey,
      requestedPtyId,
      previousStatus ? undefined : toPaneKey
    )
    const existing = this.legacyPaneKeyAliases.get(physicalPaneKey)
    if (
      (from === toPaneKey && !requestedPtyId) ||
      (requestedPtyId && existing?.ptyId === requestedPtyId && existing.stablePaneKey === toPaneKey)
    ) {
      return
    }
    const normalizedPtyId = requestedPtyId || existing?.ptyId || null
    const keepRow = !previousStatus && rows.has(toPaneKey)
    if (keepRow && !normalizedPtyId) {
      return
    }
    const tabId = parsePaneKey(toPaneKey)?.tabId
    const move = <T>(map: Map<string, T>, replace = true) => {
      const value = map.get(from)
      if (value !== undefined) {
        map.delete(from)
        if (replace) {
          map.set(toPaneKey, value)
        }
      }
      return value
    }
    const commitments = this.persistedAuthorityCommitmentsByPaneKey
    const tokens = this.hydratedLaunchTokenHashByPaneKey
    const restarts = this.restartedStatusLaunchTokenHashByPaneKey
    // A destination's own launch evidence must stay together when the source has no row.
    const keepAuthority =
      from !== toPaneKey &&
      !previousStatus &&
      (commitments.has(toPaneKey) || tokens.has(toPaneKey) || restarts.has(toPaneKey))
    const token = move(tokens, !keepAuthority)
    const persistedAuthority = commitments.get(from)
    if (persistedAuthority) {
      commitments.delete(from)
      if (!keepAuthority) {
        commitments.set(
          toPaneKey,
          Object.freeze({ ...persistedAuthority, paneKey: toPaneKey, tabId })
        )
      }
    }
    const restarted = move(restarts, !keepAuthority)
    if (!restarted && previousStatus) {
      restarts.delete(toPaneKey)
    }
    const saveAlias = () => {
      this.legacyPaneKeyAliases.set(physicalPaneKey, {
        stablePaneKey: toPaneKey,
        ptyId: normalizedPtyId,
        updatedAt,
        authorityVerified: options?.authorityVerified ?? true
      })
      this.boundPaneKeyAliases()
      this.notifyPaneKeyAliasPersistenceListener()
    }
    // The terminal can report at its new address before its first hook arrives under the old one.
    if (keepRow) {
      saveAlias()
      if (persistedAuthority || token) {
        this.scheduleStatusPersist()
      }
      return
    }
    for (const key of [fromPaneKey, from, physicalPaneKey, toPaneKey]) {
      this.takeRetiredPaneRestartId(key)
    }
    movePaneCacheState(this.state, from, toPaneKey)
    moveAgentToolCallInputs(from, toPaneKey)
    const movedStatus = rows.get(toPaneKey) as EnrichedAgentHookEventPayload | undefined
    if (movedStatus) {
      admitLegacyAgentStatus(
        this.state,
        'main-pane-alias-transfer',
        deriveCliWriterTopology(
          { ...movedStatus, paneKey: toPaneKey, tabId },
          previousStatus,
          this.cliWriterExecutionMatches
        ),
        AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
      )
    }
    const transferredStatus = rows.get(toPaneKey) as EnrichedAgentHookEventPayload | undefined
    if (this.runtimeObservedStatusPaneKeys.delete(from)) {
      this.runtimeObservedStatusPaneKeys.add(toPaneKey)
    }
    const agentExit = this.agentExitedAtByPaneKey.get(from)
    if (agentExit) {
      agentExit.paneKeys.add(toPaneKey)
      this.agentExitedAtByPaneKey.set(toPaneKey, agentExit)
    }
    move(this.activeHookTurnCompletedAtByPaneKey)
    this.programStatusFacets.move(from, toPaneKey)
    this.hookSilenceRechecks.move(from, toPaneKey)
    this.programStatusFacetRepublishes.move(from, toPaneKey)
    move(this.evidenceObservedAtByPaneKey)
    const authorityObservation = this.currentAuthorityObservations.get(from)
    if (authorityObservation) {
      this.currentAuthorityObservations.delete(from)
      this.currentAuthorityObservations.set(
        toPaneKey,
        Object.freeze({ ...authorityObservation, paneKey: toPaneKey, tabId })
      )
    }
    move(this.promptSentDedupeByPaneKey)
    this.clearAssistantMessageRetry(from)
    if (from !== toPaneKey) {
      if (previousStatus && transferredStatus) {
        this.replaceTranscriptPollRow(previousStatus, transferredStatus)
      }
      this.transcriptPollScheduler.move(from, toPaneKey)
      this.claudeHelperKills.move(from, toPaneKey, previousStatus, transferredStatus)
      this.claudePermissionDismissals.move(from, toPaneKey)
      const replay = this.replayTranscriptPolls.get(from)
      this.replayTranscriptPolls.delete(from)
      this.replayTranscriptPolls.delete(toPaneKey)
      if (replay && replay.original === transferredStatus) {
        this.replayTranscriptPolls.set(toPaneKey, replay)
      }
    }
    this.closedAgentStatusPaneKeys.delete(toPaneKey)
    saveAlias()
    this.commitStatusRowMutation(
      previousStatus,
      transferredStatus,
      options?.emitStatusRowMutation !== false
    )
    if (previousStatus || persistedAuthority || token) {
      this.scheduleStatusPersist()
      this.notifyStatusChangeListeners()
    }
  }
}
