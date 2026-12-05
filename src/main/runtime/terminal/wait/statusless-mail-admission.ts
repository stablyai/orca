import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  mergeDeferredReservedTypesByMailbox,
  type DeferredReservedTypesByMailbox
} from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  hasImmediateReadyIdleRules,
  hasQuietReadyRules
} from '../../agent-state-rules/agent-state-rules-engine'
import type { RuledScreen } from './screen-input-veto'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { hasQuietReadyScreen } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const MAX_DISCOVERY_ATTEMPTS = 3

/** Tracks bounded foreground-agent discovery attempts per PTY with per-attempt tokens so stale
 *  completions never clobber newer attempts and plain shells never poll indefinitely. */
export class StatuslessMailDiscoveryRetries {
  private readonly attemptsByPtyId = new Map<string, number>()
  private readonly inFlightTokenByPtyId = new Map<string, number>()
  private readonly reservedByPtyId = new Map<string, DeferredReservedTypesByMailbox | undefined>()
  private nextToken = 0

  reset(ptyId: string): void {
    this.attemptsByPtyId.delete(ptyId)
    this.inFlightTokenByPtyId.delete(ptyId)
    this.reservedByPtyId.delete(ptyId)
  }

  /** Begin one discovery attempt, returning its token; null when in flight or budget spent. */
  begin(
    ptyId: string,
    freshTrigger: boolean,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ): number | null {
    if (this.inFlightTokenByPtyId.has(ptyId)) {
      this.reservedByPtyId.set(
        ptyId,
        mergeDeferredReservedTypesByMailbox(this.reservedByPtyId.get(ptyId), reservedByMailbox)
      )
      return null
    }
    if (freshTrigger) {
      this.attemptsByPtyId.delete(ptyId)
    }
    const attempts = this.attemptsByPtyId.get(ptyId) ?? 0
    if (attempts >= MAX_DISCOVERY_ATTEMPTS) {
      return null
    }
    const token = ++this.nextToken
    this.attemptsByPtyId.set(ptyId, attempts + 1)
    this.inFlightTokenByPtyId.set(ptyId, token)
    this.reservedByPtyId.set(
      ptyId,
      mergeDeferredReservedTypesByMailbox(undefined, reservedByMailbox)
    )
    return token
  }

  finish(
    ptyId: string,
    token: number,
    identified: boolean
  ):
    | { stale: true }
    | {
        stale: false
        shouldRetry: boolean
        reservedByMailbox: DeferredReservedTypesByMailbox | undefined
      } {
    if (this.inFlightTokenByPtyId.get(ptyId) !== token) {
      return { stale: true }
    }
    this.inFlightTokenByPtyId.delete(ptyId)
    const reservedByMailbox = this.reservedByPtyId.get(ptyId)
    this.reservedByPtyId.delete(ptyId)
    if (identified) {
      this.attemptsByPtyId.delete(ptyId)
      return { stale: false, shouldRetry: false, reservedByMailbox }
    }
    const attempts = this.attemptsByPtyId.get(ptyId) ?? MAX_DISCOVERY_ATTEMPTS
    return { stale: false, shouldRetry: attempts < MAX_DISCOVERY_ATTEMPTS, reservedByMailbox }
  }
}

export type StatuslessReadyComposerDeps = {
  getPaneTerminalAgent: (ptyId: string) => TerminalAgent | null
  readCaughtUpRuledScreen: (ptyId: string) => RuledScreen | null
  tuiIdleEvidenceSource: TuiIdleEvidenceSource
}

export type StatuslessMailAdmissionDeps = StatuslessReadyComposerDeps & {
  getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  hasDeliverableMail: (ptyId: string, reservedByMailbox?: DeferredReservedTypesByMailbox) => boolean
  refreshForegroundAgent: (ptyId: string) => Promise<boolean>
  isAgentSettledForDelivery: (ptyId: string) => boolean
  markLiveIdleWithoutDelivering: (ptyId: string, title: string) => void
  armDeliveryRecheck: (ptyId: string, reservedByMailbox?: DeferredReservedTypesByMailbox) => void
  discoveryRetries: StatuslessMailDiscoveryRetries
}

export function isStatuslessPty(
  pty: Pick<RuntimePtyWorktreeRecord, 'lastAgentStatusObservedLive' | 'lastAgentStatus'>
): boolean {
  return !pty.lastAgentStatusObservedLive || pty.lastAgentStatus === null
}

/** Statusless panes whose own strong idle rule proves rest: from the paint itself, or once the screen is quiet. */
export function admitsStatuslessMail(agent: TerminalAgent | null): agent is TuiAgent {
  return isTuiAgent(agent) && (hasImmediateReadyIdleRules(agent) || hasQuietReadyRules(agent))
}

/** Whether a statusless pane shows a composer its own rules read as ready. */
export function hasStatuslessReadyComposer(
  pty: RuntimePtyWorktreeRecord,
  deps: StatuslessReadyComposerDeps
): boolean {
  const agent = deps.getPaneTerminalAgent(pty.ptyId)
  if (!admitsStatuslessMail(agent) || !deps.readCaughtUpRuledScreen(pty.ptyId)) {
    return false
  }
  const evidence = ptyTuiIdleEvidence(deps.tuiIdleEvidenceSource, pty, () =>
    readTerminalWaitText(pty)
  )
  // A rule that needs quiet (agy, Codex) waits for the paint to settle; an immediate one reads rest itself.
  // Only the pane's own rule may settle it: the shared text fallback also reads other agents' ready screens.
  if (hasQuietReadyRules(agent)) {
    return hasQuietReadyScreen(
      evidence.record,
      agent,
      evidence.readQuietReadyBodyEvidence,
      evidence.quiescenceMs
    )
  }
  const ruled = evidence.readAgentRuleVerdict()
  return (
    ruled?.state === 'idle' &&
    ruled.strength === 'strong' &&
    !ruled.requiresQuiet &&
    evidence.readPaintedBodyEvidence?.() === true
  )
}

/** Admit deliverable mail once the pane's own ready composer settles, or arm a recheck / discovery. */
export function prepareUnverifiedStatuslessMail(
  ptyId: string,
  deps: StatuslessMailAdmissionDeps,
  options: {
    freshTrigger: boolean
    reservedByMailbox?: DeferredReservedTypesByMailbox
    onIdentified: (reservedByMailbox?: DeferredReservedTypesByMailbox) => void
  }
): void {
  const pty = deps.getPty(ptyId)
  if (!pty?.connected || !isStatuslessPty(pty)) {
    return
  }
  const agent = deps.getPaneTerminalAgent(ptyId)
  if (agent !== null && !admitsStatuslessMail(agent)) {
    return
  }
  if (!deps.hasDeliverableMail(ptyId, options.reservedByMailbox)) {
    return
  }
  if (agent === null) {
    const token = deps.discoveryRetries.begin(
      ptyId,
      options.freshTrigger,
      options.reservedByMailbox
    )
    if (token === null) {
      return
    }
    const settle = (): void => {
      const currentAgent = deps.getPaneTerminalAgent(ptyId)
      const outcome = deps.discoveryRetries.finish(ptyId, token, currentAgent !== null)
      if (outcome.stale) {
        return
      }
      const { shouldRetry, reservedByMailbox } = outcome
      if (admitsStatuslessMail(currentAgent)) {
        options.onIdentified(reservedByMailbox)
      } else if (
        shouldRetry &&
        deps.getPty(ptyId)?.connected &&
        currentAgent === null &&
        deps.hasDeliverableMail(ptyId, reservedByMailbox)
      ) {
        deps.armDeliveryRecheck(ptyId, reservedByMailbox)
      }
    }
    void deps
      .refreshForegroundAgent(ptyId)
      .then(settle, settle)
      .catch(() => undefined)
    return
  }
  deps.discoveryRetries.reset(ptyId)
  if (hasStatuslessReadyComposer(pty, deps) && deps.isAgentSettledForDelivery(ptyId)) {
    // A statusless agent can omit status titles; its own ready paint must also authorize the notice's Enter.
    deps.markLiveIdleWithoutDelivering(ptyId, pty.lastOscTitle ?? '')
  } else {
    deps.armDeliveryRecheck(ptyId, options.reservedByMailbox)
  }
}
