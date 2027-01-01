import { movePaneCacheState } from '#shared/agent-hook-listener/listener-state'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { moveAgentToolCallInputs } from '../../tool-events/agent-tool-input-cache'
import type { AgentExits } from '../exits/agent-exits'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { CliWriterExecutions } from '../rows/cli-writer-executions'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { PendingHookReads } from '../turns/pending-hook-reads'
import type { TerminalModelWaits } from '../turns/terminal-model-waits'
import type { LaunchAuthority } from './launch-authority'
import { isValidPaneKey } from './pane-cache-keys'
import type { PaneKeyAliases } from './pane-key-aliases'
import type { PaneMemory } from './pane-memory'
import type { PaneRetirementFences } from './pane-retirement-fences'
import type { PaneStatusGate } from './pane-status-gate'

/** Moves a pane's status, and all that is remembered with it, to the pane's new key. */
export class PaneStatusMove {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: PaneKeyAliases
      launchAuthority: Pick<LaunchAuthority, 'moveCommitment' | 'refile'>
      paneGate: Pick<PaneStatusGate, 'moveToken'>
      paneFences: Pick<PaneRetirementFences, 'reopenPane' | 'takeRestartId'>
      cliWriters: Pick<CliWriterExecutions, 'derive'>
      exits: Pick<AgentExits, 'extend'>
      memory: Pick<PaneMemory, 'move'>
      pendingReads: Pick<PendingHookReads, 'move'>
      modelWaits: Pick<TerminalModelWaits, 'movePane'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
    }
  ) {}

  /** Undoes the move `ptyId` made out of `physicalPaneKey`: its status and later posts land there again. */
  return(physicalPaneKey: string, ptyId: string): void {
    const alias = this.parts.aliases.get(physicalPaneKey)
    if (alias?.ptyId !== ptyId) {
      return
    }
    if (alias.stablePaneKey !== physicalPaneKey) {
      this.transfer(alias.stablePaneKey, physicalPaneKey, ptyId)
      return
    }
    this.parts.aliases.delete(physicalPaneKey)
    this.parts.aliases.notifyPersistence()
  }

  /** The pane keeps its key in another workspace; its status and launch are that workspace's now. */
  refile(physicalPaneKey: string, worktreeId: string): void {
    const paneKey = this.parts.aliases.resolve(physicalPaneKey)
    const authorityMoved = this.parts.launchAuthority.refile(paneKey, worktreeId)
    const previous = this.parts.rows.get(paneKey)
    if (previous && previous.worktreeId !== worktreeId) {
      this.parts.rows.write({ ...previous, worktreeId }, 'main-status-update')
      this.parts.commits.commit(previous, this.parts.rows.get(paneKey), true)
    }
    if (previous || authorityMoved) {
      this.parts.persistence.schedule()
    }
  }

  /** Status, launch authority and pending work move to `toPaneKey`; later posts under the old key land there. */
  transfer(
    fromPaneKey: string,
    toPaneKey: string,
    ptyId?: string,
    updatedAt?: number,
    options?: { authorityVerified?: boolean; emitStatusRowMutation?: boolean }
  ): void {
    if (!isValidPaneKey(fromPaneKey) || !isValidPaneKey(toPaneKey)) {
      return
    }
    const from = this.parts.aliases.resolve(fromPaneKey)
    this.moveStatus(fromPaneKey, toPaneKey, ptyId, updatedAt, options)
    // A pane that reported at its new address first keeps its row there, but its model wait still moves.
    if (from !== toPaneKey) {
      this.parts.modelWaits.movePane(from, toPaneKey)
    }
  }

  private moveStatus(
    fromPaneKey: string,
    toPaneKey: string,
    ptyId?: string,
    updatedAt = Date.now(),
    options?: { authorityVerified?: boolean; emitStatusRowMutation?: boolean }
  ): void {
    const { aliases } = this.parts
    const own = aliases.get(fromPaneKey)
    const from = own?.stablePaneKey ?? fromPaneKey
    const requested = ptyId?.trim()
    if (
      from === toPaneKey &&
      (!requested || own?.ptyId === requested || fromPaneKey === toPaneKey)
    ) {
      return
    }
    const previousStatus = this.parts.rows.get(from)
    const keepRow = !previousStatus && this.parts.rows.has(toPaneKey)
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
    const authorityMoved = this.parts.launchAuthority.moveCommitment(
      from,
      toPaneKey,
      tabId,
      previousStatus !== undefined
    )
    this.parts.paneGate.moveToken(from, toPaneKey)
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
      aliases.evictOldest()
      this.parts.paneFences.reopenPane(toPaneKey)
      aliases.notifyPersistence()
    }
    // The terminal can report at its new address before its first hook arrives under the old one.
    if (keepRow) {
      saveAlias()
      if (authorityMoved) {
        this.parts.persistence.schedule()
      }
      return
    }
    for (const key of former) {
      this.parts.paneFences.takeRestartId(key)
    }
    this.parts.paneFences.takeRestartId(toPaneKey)
    movePaneCacheState(this.parts.rows.state, from, toPaneKey)
    moveAgentToolCallInputs(from, toPaneKey)
    const movedStatus = this.parts.rows.get(toPaneKey)
    if (movedStatus) {
      this.parts.rows.write(
        this.parts.cliWriters.derive({ ...movedStatus, paneKey: toPaneKey, tabId }, previousStatus),
        'main-pane-alias-transfer'
      )
    }
    const transferredStatus = this.parts.rows.get(toPaneKey)
    this.parts.exits.extend(from, toPaneKey)
    this.parts.memory.move(from, toPaneKey, tabId)
    this.parts.pendingReads.move(from, toPaneKey, previousStatus, transferredStatus)
    saveAlias()
    this.parts.commits.commit(
      previousStatus,
      transferredStatus,
      options?.emitStatusRowMutation !== false
    )
    if (previousStatus || authorityMoved) {
      this.parts.persistence.schedule()
    }
  }
}
