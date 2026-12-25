import {
  clearPaneCacheState,
  clearPaneProcessCacheState,
  clearPaneStatusCacheState
} from '../../../shared/agent-hook-listener/listener-state'
import { AgentHookServerAuthorityAliases } from './server-authority-aliases'
import type { EnrichedAgentHookEventPayload } from './server-types'

export abstract class AgentHookServerAuthorityFences extends AgentHookServerAuthorityAliases {
  protected revokeProcessAuthority(
    paneKey: string,
    retirementId?: string
  ): {
    paneKeys: Set<string>
    authorityChanged: boolean
  } {
    const { paneKeys, aliasChanged } = this.paneFences.retire(paneKey, retirementId)
    const authorityChanged = this.launchAuthority.revokeRestored(paneKeys)
    for (const key of paneKeys) {
      this.paneFences.closePane(key)
      this.paneGate.restartTokens.delete(key)
      this.launchAuthority.observed.delete(key)
      this.observations.forget(key)
    }
    if (aliasChanged) {
      this.paneKeyAliases.notifyPersistence()
    }
    return { paneKeys, authorityChanged }
  }

  protected clearPaneProcessState(paneKey: string): void {
    this.modelWaits.dropPane(paneKey)
    this.clearAssistantMessageRetry(paneKey)
    this.clearTranscriptPoll(paneKey)
    clearPaneProcessCacheState(this.state, paneKey)
    this.rowTiming.forgetPane(paneKey)
    this.runtimeObservedStatusPaneKeys.delete(paneKey)
    this.launchAuthority.observed.delete(paneKey)
    this.promptSentTelemetry.forget(paneKey)
    this.paneGate.restartTokens.delete(paneKey)
    this.programStatusFacets.delete(paneKey)
    this.hookSilenceRechecks.cancel(paneKey)
    this.programStatusFacetRepublishes.cancel(paneKey)
  }

  protected clearRevokedPaneState(paneKey: string): void {
    const hadStatus = this.state.lastStatusByPaneKey.has(paneKey)
    this.tmuxStatus.clearPane(paneKey)
    this.clearPaneProcessState(paneKey)
    clearPaneStatusCacheState(this.state, paneKey)
    if (hadStatus) {
      this.statusPersistence.schedule()
      this.notifyStatusChangeListeners()
      this.subscribers.emitPaneCleared({ paneKey })
    }
  }

  retirePaneAuthority(
    paneKey: string,
    retirementId?: string,
    options?: { emitCleared?: boolean }
  ): void {
    const { paneKeys, authorityChanged } = this.revokeProcessAuthority(paneKey, retirementId)
    const retiredRows = [...paneKeys].flatMap((key) => {
      const row = this.state.lastStatusByPaneKey.get(key) as
        | EnrichedAgentHookEventPayload
        | undefined
      return row ? [row] : []
    })
    const hadStatus = retiredRows.length > 0
    for (const key of paneKeys) {
      this.tmuxStatus.clearPane(key)
      this.clearPaneProcessState(key)
      clearPaneStatusCacheState(this.state, key)
    }
    for (const row of retiredRows) {
      this.commitStatusRowMutation(row, undefined)
    }
    if (hadStatus || authorityChanged) {
      this.statusPersistence.schedule()
      this.notifyStatusChangeListeners()
    }
    if (options?.emitCleared) {
      for (const row of retiredRows) {
        this.subscribers.emitPaneCleared({ paneKey: row.paneKey })
      }
    }
  }

  restorePaneAuthority(paneKey: string): boolean {
    return this.paneFences.restorePane(paneKey)
  }

  /** A retired pane whose tab is open still hears the program running in it: its live report,
   *  then any report while that program's row stands. In-band reports arrive in byte order, so
   *  the fence that keeps the ended run's hooks out stays up. */
  protected admitProgramToRetiredPane(paneKey: string, liveReport: boolean): boolean {
    const ownerPaneKey = this.paneKeyAliases.resolve(paneKey)
    if (!this.paneFences.isPaneClosed(ownerPaneKey) || this.paneFences.isShut(ownerPaneKey)) {
      return false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this server stores enriched accepted rows in the listener's base-typed cache.
    const row = this.state.lastStatusByPaneKey.get(ownerPaneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (row && !row.providerSessionOnly && row.observation?.origin === 'osc') {
      return true
    }
    if (liveReport) {
      this.observations.rebind(ownerPaneKey)
    }
    return liveReport
  }

  clearPaneKeyAliasesForPty(
    ptyId: string,
    options?: { shouldClearStablePaneKey?: (paneKey: string) => boolean }
  ): void {
    let aliasChanged = false
    let statusChanged = false
    const clearedStatusPaneKeys = new Set<string>()
    const clearedStatusRows = new Map<string, EnrichedAgentHookEventPayload>()
    for (const [legacyPaneKey, entry] of this.paneKeyAliases) {
      if (entry.ptyId !== ptyId) {
        continue
      }
      const shouldClearStablePaneKey =
        options?.shouldClearStablePaneKey?.(entry.stablePaneKey) ?? true
      const revokedPaneKeys = new Set([legacyPaneKey])
      if (shouldClearStablePaneKey) {
        revokedPaneKeys.add(entry.stablePaneKey)
      }
      if (this.launchAuthority.revokeRestored(revokedPaneKeys)) {
        statusChanged = true
      }
      this.paneKeyAliases.delete(legacyPaneKey)
      clearPaneCacheState(this.state, legacyPaneKey)
      this.rowTiming.forgetTurn(legacyPaneKey)
      this.launchAuthority.observed.delete(legacyPaneKey)
      this.promptSentTelemetry.forget(legacyPaneKey)
      if (shouldClearStablePaneKey && this.state.lastStatusByPaneKey.has(entry.stablePaneKey)) {
        statusChanged = true
        clearedStatusPaneKeys.add(entry.stablePaneKey)
        clearedStatusRows.set(
          entry.stablePaneKey,
          this.state.lastStatusByPaneKey.get(entry.stablePaneKey) as EnrichedAgentHookEventPayload
        )
      }
      if (shouldClearStablePaneKey) {
        // Hydrated PTYs may lack ptyPaneKey; alias cleanup must evict their stable rows.
        clearPaneCacheState(this.state, entry.stablePaneKey)
        this.rowTiming.forgetTurn(entry.stablePaneKey)
        this.runtimeObservedStatusPaneKeys.delete(entry.stablePaneKey)
        this.launchAuthority.observed.delete(entry.stablePaneKey)
        this.promptSentTelemetry.forget(entry.stablePaneKey)
      }
      aliasChanged = true
    }
    if (aliasChanged) {
      this.paneKeyAliases.notifyPersistence()
    }
    for (const row of clearedStatusRows.values()) {
      this.commitStatusRowMutation(row, undefined)
    }
    if (statusChanged) {
      this.statusPersistence.schedule()
      this.notifyStatusChangeListeners()
      for (const paneKey of clearedStatusPaneKeys) {
        this.subscribers.emitPaneCleared({ paneKey })
      }
    }
  }
}
