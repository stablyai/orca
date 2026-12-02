import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { RuledScreen } from './screen-input-veto'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { hasQuietReadyScreen } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

export type AntigravityQuietComposerDeps = {
  getPaneTerminalAgent: (ptyId: string) => TerminalAgent | null
  readCaughtUpRuledScreen: (ptyId: string) => RuledScreen | null
  tuiIdleEvidenceSource: TuiIdleEvidenceSource
}

export type AntigravityMailAdmissionDeps = AntigravityQuietComposerDeps & {
  getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  hasDeliverableMail: (ptyId: string) => boolean
  refreshForegroundAgent: (ptyId: string) => Promise<boolean>
  isAgentSettledForDelivery: (ptyId: string) => boolean
  markLiveIdleWithoutDelivering: (ptyId: string, title: string) => void
  armDeliveryRecheck: (ptyId: string) => void
}

export function isStatuslessPty(
  pty: Pick<RuntimePtyWorktreeRecord, 'lastAgentStatusObservedLive' | 'lastAgentStatus'>
): boolean {
  return !pty.lastAgentStatusObservedLive || pty.lastAgentStatus === null
}

/** Whether a statusless Antigravity pane shows its own quiet, caught-up ready composer. */
export function hasQuietAntigravityComposer(
  pty: RuntimePtyWorktreeRecord,
  deps: AntigravityQuietComposerDeps
): boolean {
  if (
    deps.getPaneTerminalAgent(pty.ptyId) !== 'antigravity' ||
    !deps.readCaughtUpRuledScreen(pty.ptyId)
  ) {
    return false
  }
  const evidence = ptyTuiIdleEvidence(deps.tuiIdleEvidenceSource, pty, () =>
    readTerminalWaitText(pty)
  )
  return hasQuietReadyScreen(
    evidence.record,
    'antigravity',
    evidence.readQuietReadyBodyEvidence,
    evidence.quiescenceMs
  )
}

/** Admit a statusless Antigravity terminal with deliverable mail once its quiet composer settles,
 *  or arm a recheck / foreground discovery when it is not ready or not yet identified. */
export function prepareUnverifiedAntigravityMail(
  ptyId: string,
  deps: AntigravityMailAdmissionDeps,
  onIdentified: () => void
): void {
  const pty = deps.getPty(ptyId)
  if (!pty?.connected || !isStatuslessPty(pty)) {
    return
  }
  const agent = deps.getPaneTerminalAgent(ptyId)
  if (agent !== 'antigravity' && agent !== null) {
    return
  }
  if (!deps.hasDeliverableMail(ptyId)) {
    return
  }
  if (agent === null) {
    void deps
      .refreshForegroundAgent(ptyId)
      .then((changed) => {
        if (changed && deps.getPaneTerminalAgent(ptyId) === 'antigravity') {
          onIdentified()
        }
      })
      .catch(() => undefined)
    return
  }
  if (hasQuietAntigravityComposer(pty, deps) && deps.isAgentSettledForDelivery(ptyId)) {
    // agy can omit status titles; its own ready paint must also authorize the notice's Enter.
    deps.markLiveIdleWithoutDelivering(ptyId, pty.lastOscTitle ?? '')
  } else {
    deps.armDeliveryRecheck(ptyId)
  }
}
