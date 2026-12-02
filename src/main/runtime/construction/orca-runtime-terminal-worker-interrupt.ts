import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { makePaneKey, parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { hookLeadTurnState } from '../../../shared/agent-status/lifecycle/hook-lead-turn-state'
import { workingAgentStopKey } from '../../../shared/terminal/input/agent-smart-keys'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { toAgentStatusIpcPayload } from '../../agent-hooks/server/server-status-identity'
import { OrchestrationError } from '../orchestration/orchestration-error'
import type { DispatchContextRow } from '../orchestration/db/orchestration-records'
import type { PointerInterruptObservation } from '../orchestration/mailbox/terminal-pointer/mailbox-pointer-interrupt'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { detectTerminalWaitBlockedReason } from '../terminal/wait/terminal-wait-detection'
import { evaluateTuiIdle, hasExplicitIdleTitle } from '../terminal/wait/tui-idle-evidence'
import { ptyTuiIdleEvidence } from '../terminal/wait/tui-idle-evidence-source'
import { readTuiIdleHookTurn } from '../terminal/wait/tui-idle-hook-lane'
import { OrcaRuntimeWithAgentQuestions } from './orca-runtime-agent-questions'

type InterruptAgent = 'claude' | 'codex'

const UNSUPPORTED_TERMINAL =
  'This worker terminal does not support send --interrupt. Use `orca terminal send --terminal <handle> --interrupt`, then run `orca orchestration send` without --interrupt. No effects were applied.'

function unsupportedTerminal(): never {
  throw new OrchestrationError('unsupported_capability', UNSUPPORTED_TERMINAL, {
    effectsApplied: false
  })
}

export abstract class OrcaRuntimeWithTerminalWorkerInterrupt extends OrcaRuntimeWithAgentQuestions {
  protected abstract readonly readLocalWorkerTurn: (
    paneKey: string
  ) => EnrichedAgentHookEventPayload | null

  /** Pre-effect capability/authority check. The returned callback belongs to the committed send. */
  prepareTerminalWorkerInterrupt(
    dispatch: DispatchContextRow,
    revalidate: () => void
  ): (mailbox: string) => void {
    const {
      assignee_handle: handle,
      assignee_pane_key: paneKey,
      process_incarnation: incarnation
    } = dispatch
    const leafId = parsePaneKey(paneKey ?? '')?.leafId
    const pty = this.ptysById.get(incarnation?.slice(0, incarnation.lastIndexOf(':')) ?? '')
    const agent = pty?.launchAgent ?? pty?.launchCommandAgent
    if (
      !handle ||
      !leafId ||
      !pty?.incarnationId ||
      !pty.connected ||
      pty.connectionId ||
      pty.isWsl ||
      incarnation !== `${pty.ptyId}:${pty.incarnationId}` ||
      (agent !== 'claude' && agent !== 'codex')
    ) {
      unsupportedTerminal()
    }
    const { ptyId } = pty
    const write = this.ptyController?.bindGuardedWorkerStop?.(ptyId, pty.incarnationId)
    const key = workingAgentStopKey(agent)
    const currentPane = () => this.interruptPaneKey(pty, leafId)
    if (!write || !key || !currentPane()) {
      unsupportedTerminal()
    }
    revalidate()
    return (mailbox) => {
      if (this.orchestrationMailboxPointerDelivery.interruptHolding(ptyId)) {
        return
      }
      const pane = currentPane()
      const row = pane && this.readLocalWorkerTurn(pane)
      const turn = row && row.hostTurn
      const startedAt = row && row.turnStartedAt
      const launchToken = pty.launchToken
      if (
        !pane ||
        !row ||
        !launchToken ||
        row.launchToken !== launchToken ||
        row.payload.agentType !== agent ||
        !turn ||
        !startedAt ||
        turn.currentTurnKey === 'seed' ||
        turn.completed?.turnKey === turn.currentTurnKey ||
        hookLeadTurnState(row.payload) !== 'working' ||
        Date.now() - (row.evidenceObservedAt ?? row.receivedAt) > AGENT_STATUS_STALE_AFTER_MS ||
        (this.terminalRunFacts.readLastInputAt(ptyId) ?? 0) > row.receivedAt ||
        this.interruptReachedIdleTitle(pty, startedAt)
      ) {
        return
      }
      const db = this.getOrchestrationDb()
      const run = db.getCurrentRunForPane(pane)?.id
      const workingSequence = this.agentPromptLifecycleByPtyId.get(ptyId)?.workingSequence
      const permissionSequence = this.agentPromptPermissionSequenceByPtyId.get(ptyId)
      const inputAt = this.terminalRunFacts.readLastInputAt(ptyId)
      const read = () => {
        const current = currentPane()
        if (
          !current ||
          pty.launchToken !== launchToken ||
          this.terminalRunFacts.readLastInputAt(ptyId) !== inputAt ||
          db.getCurrentRunForPane(current)?.id !== run ||
          db.getActiveDispatchForIdentity(handle, current)?.id !== dispatch.id ||
          !db.isDispatchProcessCurrent({
            dispatchId: dispatch.id,
            paneKey: current,
            processIncarnation: incarnation
          }) ||
          db.isWorkerStopRequested(dispatch.id)
        ) {
          return null
        }
        const status = this.readLocalWorkerTurn(current)
        return status?.launchToken === launchToken &&
          status.payload.agentType === agent &&
          status.turnStartedAt === startedAt &&
          status.hostTurn?.owner === turn.owner &&
          status.hostTurn.currentTurnKey === turn.currentTurnKey
          ? status
          : null
      }
      const observe = (): PointerInterruptObservation => {
        const status = read()
        if (!status) {
          return { kind: 'stale' }
        }
        const ended = status.hostTurn?.completed?.turnKey === turn.currentTurnKey
        if (!ended && !this.interruptReachedIdleTitle(pty, startedAt)) {
          return { kind: 'working' }
        }
        return this.readInterruptComposer(pty, agent, handle, status)
      }
      this.orchestrationMailboxPointerDelivery.armInterrupt({
        ptyId,
        leafId,
        mailbox,
        turn: JSON.stringify([incarnation, turn.owner, turn.currentTurnKey, startedAt]),
        observe,
        stop: (deadline, signal) => {
          revalidate()
          const current = read()
          const typed = this.readCaughtUpComposerTypedText(ptyId)
          const screen = this.tuiIdleEvidenceSource.readCaughtUpRuledScreen?.(ptyId)
          if (
            signal.aborted ||
            !current ||
            hookLeadTurnState(current.payload) !== 'working' ||
            current.hostTurn?.completed?.turnKey === turn.currentTurnKey ||
            workingSequence !== this.agentPromptLifecycleByPtyId.get(ptyId)?.workingSequence ||
            permissionSequence !== this.agentPromptPermissionSequenceByPtyId.get(ptyId) ||
            pty.lastAgentStatus === 'permission' ||
            (typed !== null && typed !== '') ||
            !screen ||
            detectTerminalWaitBlockedReason(screen.lines.join('\n')) ||
            this.interruptReachedIdleTitle(pty, startedAt) ||
            !write(agent, key, deadline)
          ) {
            return false
          }
          if (agent === 'claude') {
            this.onClaudeTerminalEvidence?.(current.paneKey, { kind: 'input', data: key })
          }
          return true
        }
      })
    }
  }

  private interruptPaneKey(pty: RuntimePtyWorktreeRecord, leafId: string): string | null {
    const { ptyId, incarnationId } = pty
    if (this.ptysById.get(ptyId) !== pty || !pty.connected) {
      return null
    }
    const leaf = this.getLeavesForPty(ptyId).find((candidate) => candidate.leafId === leafId)
    if (!leaf || !leaf.connected || !leaf.writable) {
      return null
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const binding = startedMainTerminalSurfaces(this)?.publishedInputBinding(leaf.tabId, leafId)
      if (
        binding?.ptyId !== ptyId ||
        (binding.incarnationId && binding.incarnationId !== incarnationId)
      ) {
        return null
      }
    }
    return makePaneKey(leaf.tabId, leafId)
  }

  private interruptReachedIdleTitle(pty: RuntimePtyWorktreeRecord, startedAt: number): boolean {
    return (
      pty.lastAgentStatusObservedLive &&
      pty.lastAgentStatus === 'idle' &&
      (pty.lastOscTitleEpochMs ?? 0) > startedAt &&
      hasExplicitIdleTitle(pty)
    )
  }

  private readInterruptComposer(
    pty: RuntimePtyWorktreeRecord,
    agent: InterruptAgent,
    handle: string,
    row: EnrichedAgentHookEventPayload
  ): PointerInterruptObservation {
    const screen = this.tuiIdleEvidenceSource.readCaughtUpRuledScreen?.(pty.ptyId)
    const text = screen?.lines.join('\n') ?? ''
    const blocked = () => detectTerminalWaitBlockedReason(text)
    const source = {
      ...this.tuiIdleEvidenceSource,
      getAdoptedPtyIdleStatus: () => null,
      getPaneAgent: () => agent,
      getHookTurn: () =>
        readTuiIdleHookTurn({
          agent,
          handles: [handle],
          paneKeys: [row.paneKey],
          hookRows: [toAgentStatusIpcPayload(row)],
          launchToken: pty.launchToken,
          // A quiet post-Stop Codex still gets its full final frame window.
          tailIncludes: () => true,
          resolveBlockedText: blocked
        })
    }
    const evidence = ptyTuiIdleEvidence(source, pty, () => text)
    const verdict = evaluateTuiIdle({ ...evidence, readTailBlockedReason: blocked })
    if (verdict.kind === 'pending') {
      return { kind: 'pending', recheckAt: verdict.recheckAt }
    }
    return verdict.kind === 'ready-strong' &&
      screen &&
      this.readCaughtUpComposerTypedText(pty.ptyId) === ''
      ? { kind: 'ready' }
      : { kind: 'pending' }
  }
}
