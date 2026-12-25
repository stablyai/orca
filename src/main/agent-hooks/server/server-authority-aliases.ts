import { deriveCliWriterTopology } from './cli-writer-observation'
import {
  admitLegacyAgentStatus,
  movePaneCacheState
} from '../../../shared/agent-hook-listener/listener-state'
import { moveAgentToolCallInputs } from '../tool-events/agent-tool-input-cache'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../shared/agent-status/transport/agent-status-legacy-adapter'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  isServerRow,
  type AgentHookAuthorityAttestation,
  type PaneKeyAliasPersistenceListener
} from './server-types'
import type { LaunchAuthority } from './launch-authority'
import type { PaneKeyAliases } from './pane-key-aliases'
import { isValidPaneKey } from './server-status-identity'
import { AgentHookServerStatusRetries } from './server-status-retries'

export abstract class AgentHookServerAuthorityAliases extends AgentHookServerStatusRetries {
  setPaneKeyAliasPersistenceListener(listener: PaneKeyAliasPersistenceListener | null): void {
    this.paneKeyAliases.setPersistenceListener(listener)
  }

  resolvePaneAuthorityOwner(paneKey: string): string {
    return this.paneKeyAliases.resolve(paneKey)
  }

  canTransferPaneAuthority(...args: Parameters<PaneKeyAliases['canTransferFrom']>): boolean {
    return this.paneKeyAliases.canTransferFrom(...args)
  }

  registerPaneKeyAlias(...args: Parameters<PaneKeyAliases['register']>): void {
    this.paneKeyAliases.register(...args)
  }

  attestCompatibilityAuthority(
    candidate: Parameters<LaunchAuthority['attest']>[0]
  ): AgentHookAuthorityAttestation | null {
    return this.launchAuthority.attest(candidate)
  }

  /** Undoes the move `ptyId` made out of `physicalPaneKey`: its status and later posts land there again. */
  returnPaneAuthority(physicalPaneKey: string, ptyId: string): void {
    const alias = this.paneKeyAliases.get(physicalPaneKey)
    if (alias?.ptyId !== ptyId) {
      return
    }
    if (alias.stablePaneKey !== physicalPaneKey) {
      this.transferPaneAuthority(alias.stablePaneKey, physicalPaneKey, ptyId)
      return
    }
    this.paneKeyAliases.delete(physicalPaneKey)
    this.paneKeyAliases.notifyPersistence()
  }

  transferPaneAuthority(
    fromPaneKey: string,
    toPaneKey: string,
    ptyId?: string,
    updatedAt?: number,
    options?: { authorityVerified?: boolean; emitStatusRowMutation?: boolean }
  ): void {
    if (!isValidPaneKey(fromPaneKey) || !isValidPaneKey(toPaneKey)) {
      return
    }
    const from = this.paneKeyAliases.resolve(fromPaneKey)
    this.movePaneStatus(fromPaneKey, toPaneKey, ptyId, updatedAt, options)
    // A pane that reported at its new address first keeps its row there, but its model wait still moves.
    if (from !== toPaneKey) {
      this.modelWaits.movePane(from, toPaneKey)
    }
  }

  private movePaneStatus(
    fromPaneKey: string,
    toPaneKey: string,
    ptyId?: string,
    updatedAt = Date.now(),
    options?: { authorityVerified?: boolean; emitStatusRowMutation?: boolean }
  ): void {
    const aliases = this.paneKeyAliases
    const own = aliases.get(fromPaneKey)
    const from = own?.stablePaneKey ?? fromPaneKey
    const requested = ptyId?.trim()
    if (
      from === toPaneKey &&
      (!requested || own?.ptyId === requested || fromPaneKey === toPaneKey)
    ) {
      return
    }
    const getRow = (key: string) => {
      const row = this.state.lastStatusByPaneKey.get(key)
      return row && isServerRow(row) ? row : undefined
    }
    const previousStatus = getRow(from)
    const keepRow = !previousStatus && this.state.lastStatusByPaneKey.has(toPaneKey)
    let terminal = requested || own?.ptyId || null
    const former = new Set([fromPaneKey, from])
    for (const [key, alias] of aliases) {
      if (terminal && alias.ptyId ? alias.ptyId === terminal : alias.stablePaneKey === from) {
        terminal ??= alias.ptyId
        former.add(key)
      }
    }
    if (keepRow && !terminal) {
      return
    }
    const tabId = parsePaneKey(toPaneKey)?.tabId
    const authorityMoved = this.launchAuthority.moveCommitment(
      from,
      toPaneKey,
      tabId,
      previousStatus !== undefined
    )
    this.paneGate.moveToken(from, toPaneKey)
    const saveAlias = () => {
      aliases.delete(toPaneKey)
      former.delete(toPaneKey)
      const entry = {
        stablePaneKey: toPaneKey,
        ptyId: terminal,
        updatedAt,
        authorityVerified: options?.authorityVerified ?? true
      }
      for (const key of former) {
        aliases.delete(key)
        aliases.set(key, entry)
      }
      this.paneKeyAliases.evictOldest()
      this.paneFences.reopenPane(toPaneKey)
      this.paneKeyAliases.notifyPersistence()
    }
    // The terminal can report at its new address before its first hook arrives under the old one.
    if (keepRow) {
      saveAlias()
      if (authorityMoved) {
        this.statusPersistence.schedule()
      }
      return
    }
    for (const key of former) {
      this.paneFences.takeRestartId(key)
    }
    this.paneFences.takeRestartId(toPaneKey)
    movePaneCacheState(this.state, from, toPaneKey)
    moveAgentToolCallInputs(from, toPaneKey)
    const movedStatus = getRow(toPaneKey)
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
    const transferredStatus = getRow(toPaneKey)
    if (this.runtimeObservedStatusPaneKeys.delete(from)) {
      this.runtimeObservedStatusPaneKeys.add(toPaneKey)
    }
    const agentExit = this.agentExitedAtByPaneKey.get(from)
    if (agentExit) {
      agentExit.paneKeys.add(toPaneKey)
      this.agentExitedAtByPaneKey.set(toPaneKey, agentExit)
    }
    this.rowTiming.movePane(from, toPaneKey)
    this.programStatusFacets.move(from, toPaneKey)
    this.hookSilenceRechecks.move(from, toPaneKey)
    this.programStatusFacetRepublishes.move(from, toPaneKey)
    this.launchAuthority.moveObservation(from, toPaneKey, tabId)
    this.promptSentTelemetry.move(from, toPaneKey)
    this.clearAssistantMessageRetry(from)
    if (from !== toPaneKey) {
      this.transcriptPolls.movePane(from, toPaneKey, previousStatus, transferredStatus)
      this.claudeHelperKills.move(from, toPaneKey, previousStatus, transferredStatus)
      this.interrupts.moveClaudeDismissal(from, toPaneKey)
    }
    saveAlias()
    this.commitStatusRowMutation(
      previousStatus,
      transferredStatus,
      options?.emitStatusRowMutation !== false
    )
    if (previousStatus || authorityMoved) {
      this.statusPersistence.schedule()
      this.notifyStatusChangeListeners()
    }
  }
}
