import {
  clearPaneCacheState,
  clearPaneProcessCacheState,
  clearPaneStatusCacheState
} from '#shared/agent-hook-listener/listener-state'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import type { AgentExits } from '../exits/agent-exits'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { PromptSentTelemetry } from '../rows/prompt-sent-telemetry'
import type { RuntimeObservedPanes } from '../rows/runtime-observed-panes'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusRowTiming } from '../rows/status-row-timing'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { StatusSubscribers } from '../rows/status-subscribers'
import type { PendingHookReads } from '../turns/pending-hook-reads'
import type { TerminalModelWaits } from '../turns/terminal-model-waits'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { LaunchAuthority } from './launch-authority'
import type { PaneKeyAliases } from './pane-key-aliases'
import type { PaneMemory } from './pane-memory'
import type { PaneRetirementFences } from './pane-retirement-fences'
import type { PaneStatusGate } from './pane-status-gate'

/** Ends a pane's status: its agent's process gone, its PTY retired, or the pane itself closed. */
export class PaneStatusTeardown {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: PaneKeyAliases
      paneFences: Pick<PaneRetirementFences, 'retire' | 'closePane'>
      paneGate: Pick<PaneStatusGate, 'liftRestartFence'>
      launchAuthority: Pick<LaunchAuthority, 'revokeRestored' | 'forgetObservation'>
      observations: Pick<AgentStatusObservationSequencer, 'forget'>
      memory: Pick<PaneMemory, 'forget'>
      rowTiming: Pick<StatusRowTiming, 'forgetTurn'>
      observedPanes: Pick<RuntimeObservedPanes, 'forget'>
      promptSent: Pick<PromptSentTelemetry, 'forget'>
      exits: Pick<AgentExits, 'forget'>
      modelWaits: Pick<TerminalModelWaits, 'dropPane'>
      tmuxStatus: Pick<TmuxPaneStatus, 'clearPane'>
      pendingReads: Pick<PendingHookReads, 'cancel'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      subscribers: Pick<StatusSubscribers, 'emitPaneCleared'>
      waitReasons?: Pick<PaneWaitReasons, 'forget'>
      /** Ends the pane's pending exit proofs, and on a retired pane what a command mark left alive. */
      forgetProofs: (paneKey: string, paneRetired: boolean) => void
    }
  ) {}

  /** Fences the pane's launch out; answers every key it reached. */
  revokeAuthority(
    paneKey: string,
    retirementId?: string
  ): {
    paneKeys: Set<string>
    authorityChanged: boolean
  } {
    const { paneKeys, aliasChanged } = this.parts.paneFences.retire(paneKey, retirementId)
    const authorityChanged = this.parts.launchAuthority.revokeRestored(paneKeys)
    for (const key of paneKeys) {
      this.parts.paneFences.closePane(key)
      this.parts.paneGate.liftRestartFence(key)
      this.parts.launchAuthority.forgetObservation(key)
      this.parts.observations.forget(key)
    }
    if (aliasChanged) {
      this.parts.aliases.notifyPersistence()
    }
    return { paneKeys, authorityChanged }
  }

  /** The pane's agent process is gone, and with it all that only that process kept true. */
  clearProcessState(paneKey: string): void {
    this.parts.modelWaits.dropPane(paneKey)
    this.parts.pendingReads.cancel(paneKey)
    clearPaneProcessCacheState(this.parts.rows.state, paneKey)
    this.parts.memory.forget(paneKey)
  }

  /** The pane's row goes with authority already revoked; the caller commits the change. */
  clearRevoked(paneKey: string): void {
    const hadStatus = this.parts.rows.has(paneKey)
    this.parts.tmuxStatus.clearPane(paneKey)
    this.clearProcessState(paneKey)
    clearPaneStatusCacheState(this.parts.rows.state, paneKey)
    if (hadStatus) {
      this.parts.persistence.schedule()
      this.parts.subscribers.emitPaneCleared({ paneKey })
    }
  }

  /** Retires the pane: its status goes, and no old process may report in it until `restorePane`. */
  retire(paneKey: string, retirementId?: string): void {
    const { paneKeys, authorityChanged } = this.revokeAuthority(paneKey, retirementId)
    const retiredRows = [...paneKeys].flatMap((key) => {
      const row = this.parts.rows.get(key)
      return row ? [row] : []
    })
    const hadStatus = retiredRows.length > 0
    for (const key of paneKeys) {
      this.parts.tmuxStatus.clearPane(key)
      this.clearProcessState(key)
      clearPaneStatusCacheState(this.parts.rows.state, key)
    }
    for (const row of retiredRows) {
      this.parts.commits.commit(row, undefined)
    }
    if (hadStatus || authorityChanged) {
      this.parts.persistence.schedule()
    }
  }

  clear(
    paneKey: string,
    options?: {
      emitStatusRowMutation?: boolean
      preserveTmuxInnerSubjects?: boolean
      statusUnavailable?: true
      /** The pane's PTY is retired, not just its agent. */
      forgetAgentExit?: true
    }
  ): void {
    const resolvedPaneKey = this.parts.aliases.resolve(paneKey)
    this.parts.forgetProofs(resolvedPaneKey, options?.forgetAgentExit === true)
    if (options?.forgetAgentExit) {
      this.parts.exits.forget(paneKey)
    }
    if (!options?.preserveTmuxInnerSubjects) {
      this.parts.tmuxStatus.clearPane(resolvedPaneKey)
    }
    const paneKeys = new Set([paneKey, resolvedPaneKey])
    // Why: only persist when a status entry was actually evicted; dropping prompt/tool caches doesn't change the file.
    const previousStatus = this.parts.rows.get(resolvedPaneKey)
    const hadStatus = previousStatus !== undefined
    this.clearProcessState(resolvedPaneKey)
    clearPaneStatusCacheState(this.parts.rows.state, resolvedPaneKey)
    let clearedAlias = false
    for (const [legacyPaneKey, alias] of this.parts.aliases) {
      if (alias.stablePaneKey === resolvedPaneKey) {
        this.parts.aliases.delete(legacyPaneKey)
        paneKeys.add(legacyPaneKey)
        paneKeys.add(alias.stablePaneKey)
        this.clearProcessState(legacyPaneKey)
        clearPaneStatusCacheState(this.parts.rows.state, legacyPaneKey)
        clearedAlias = true
      }
    }
    const authorityChanged = this.parts.launchAuthority.revokeRestored(paneKeys)
    if (clearedAlias) {
      this.parts.aliases.notifyPersistence()
    }
    if (options?.emitStatusRowMutation !== false) {
      this.parts.commits.commit(previousStatus, undefined)
    }
    if (hadStatus || authorityChanged) {
      this.parts.observedPanes.forget(resolvedPaneKey)
      this.parts.persistence.schedule()
      this.parts.subscribers.emitPaneCleared({
        paneKey: resolvedPaneKey,
        statusUnavailable: options?.statusUnavailable
      })
    }
  }

  /** A PTY ended: its aliases go, and with them the status of the panes only it reported for. */
  clearForPty(
    ptyId: string,
    options?: { shouldClearStablePaneKey?: (paneKey: string) => boolean }
  ): void {
    let aliasChanged = false
    let statusChanged = false
    const clearedStatusRows = new Map<string, EnrichedAgentHookEventPayload>()
    for (const [legacyPaneKey, entry] of this.parts.aliases) {
      if (entry.ptyId !== ptyId) {
        continue
      }
      const shouldClearStablePaneKey =
        options?.shouldClearStablePaneKey?.(entry.stablePaneKey) ?? true
      const revokedPaneKeys = new Set([legacyPaneKey])
      if (shouldClearStablePaneKey) {
        revokedPaneKeys.add(entry.stablePaneKey)
      }
      if (this.parts.launchAuthority.revokeRestored(revokedPaneKeys)) {
        statusChanged = true
      }
      this.parts.aliases.delete(legacyPaneKey)
      clearPaneCacheState(this.parts.rows.state, legacyPaneKey)
      this.parts.rowTiming.forgetTurn(legacyPaneKey)
      this.parts.launchAuthority.forgetObservation(legacyPaneKey)
      this.parts.promptSent.forget(legacyPaneKey)
      this.parts.waitReasons?.forget(legacyPaneKey)
      if (shouldClearStablePaneKey) {
        const row = this.parts.rows.get(entry.stablePaneKey)
        if (row) {
          statusChanged = true
          clearedStatusRows.set(entry.stablePaneKey, row)
        }
        // Hydrated PTYs may lack ptyPaneKey; alias cleanup must evict their stable rows.
        this.clearProcessState(entry.stablePaneKey)
        clearPaneCacheState(this.parts.rows.state, entry.stablePaneKey)
        this.parts.rowTiming.forgetTurn(entry.stablePaneKey)
        this.parts.observedPanes.forget(entry.stablePaneKey)
        this.parts.launchAuthority.forgetObservation(entry.stablePaneKey)
        this.parts.promptSent.forget(entry.stablePaneKey)
        this.parts.waitReasons?.forget(entry.stablePaneKey)
      }
      aliasChanged = true
    }
    if (aliasChanged) {
      this.parts.aliases.notifyPersistence()
    }
    for (const row of clearedStatusRows.values()) {
      this.parts.commits.commit(row, undefined)
    }
    if (statusChanged) {
      this.parts.persistence.schedule()
      for (const paneKey of clearedStatusRows.keys()) {
        this.parts.subscribers.emitPaneCleared({ paneKey })
      }
    }
  }
}
