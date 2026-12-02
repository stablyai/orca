import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { mergeDeferredReservedTypes } from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { RuledScreen } from './screen-input-veto'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { hasQuietReadyScreen } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const MAX_DISCOVERY_ATTEMPTS = 3

/** Tracks bounded foreground-agent discovery attempts per PTY so transient refresh misses recover
 *  while plain shells never poll indefinitely. */
export class AntigravityDiscoveryRetries {
  private readonly attemptsByPtyId = new Map<string, number>()
  private readonly inFlightByPtyId = new Set<string>()
  private readonly reservedTypesByPtyId = new Map<string, ReadonlySet<string> | undefined>()

  reset(ptyId: string): void {
    this.attemptsByPtyId.delete(ptyId)
    this.inFlightByPtyId.delete(ptyId)
    this.reservedTypesByPtyId.delete(ptyId)
  }

  /** Begin one discovery attempt; merges reservations even while a read is already in flight. */
  begin(ptyId: string, freshTrigger: boolean, reservedTypes?: ReadonlySet<string>): boolean {
    if (this.inFlightByPtyId.has(ptyId)) {
      this.reservedTypesByPtyId.set(
        ptyId,
        mergeDeferredReservedTypes(
          this.reservedTypesByPtyId.has(ptyId),
          this.reservedTypesByPtyId.get(ptyId),
          reservedTypes
        )
      )
      return false
    }
    if (freshTrigger) {
      this.attemptsByPtyId.delete(ptyId)
    }
    const attempts = this.attemptsByPtyId.get(ptyId) ?? 0
    if (attempts >= MAX_DISCOVERY_ATTEMPTS) {
      return false
    }
    this.attemptsByPtyId.set(ptyId, attempts + 1)
    this.inFlightByPtyId.add(ptyId)
    this.reservedTypesByPtyId.set(
      ptyId,
      mergeDeferredReservedTypes(false, undefined, reservedTypes)
    )
    return true
  }

  finish(
    ptyId: string,
    identified: boolean
  ): { shouldRetry: boolean; reservedTypes: ReadonlySet<string> | undefined } {
    this.inFlightByPtyId.delete(ptyId)
    const reservedTypes = this.reservedTypesByPtyId.get(ptyId)
    this.reservedTypesByPtyId.delete(ptyId)
    if (identified) {
      this.attemptsByPtyId.delete(ptyId)
      return { shouldRetry: false, reservedTypes }
    }
    const attempts = this.attemptsByPtyId.get(ptyId) ?? MAX_DISCOVERY_ATTEMPTS
    return { shouldRetry: attempts < MAX_DISCOVERY_ATTEMPTS, reservedTypes }
  }
}

export type AntigravityQuietComposerDeps = {
  getPaneTerminalAgent: (ptyId: string) => TerminalAgent | null
  readCaughtUpRuledScreen: (ptyId: string) => RuledScreen | null
  tuiIdleEvidenceSource: TuiIdleEvidenceSource
}

export type AntigravityMailAdmissionDeps = AntigravityQuietComposerDeps & {
  getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  hasDeliverableMail: (ptyId: string, reservedTypes?: ReadonlySet<string>) => boolean
  refreshForegroundAgent: (ptyId: string) => Promise<boolean>
  isAgentSettledForDelivery: (ptyId: string) => boolean
  markLiveIdleWithoutDelivering: (ptyId: string, title: string) => void
  armDeliveryRecheck: (ptyId: string, reservedTypes?: ReadonlySet<string>) => void
  discoveryRetries: AntigravityDiscoveryRetries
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
 *  or arm a recheck / bounded foreground discovery when it is not ready or not yet identified. */
export function prepareUnverifiedAntigravityMail(
  ptyId: string,
  deps: AntigravityMailAdmissionDeps,
  options: {
    freshTrigger: boolean
    reservedTypes?: ReadonlySet<string>
    onIdentified: (reservedTypes?: ReadonlySet<string>) => void
  }
): void {
  const pty = deps.getPty(ptyId)
  if (!pty?.connected || !isStatuslessPty(pty)) {
    return
  }
  const agent = deps.getPaneTerminalAgent(ptyId)
  if (agent !== 'antigravity' && agent !== null) {
    return
  }
  if (!deps.hasDeliverableMail(ptyId, options.reservedTypes)) {
    return
  }
  if (agent === null) {
    if (!deps.discoveryRetries.begin(ptyId, options.freshTrigger, options.reservedTypes)) {
      return
    }
    const settle = (changed: boolean): void => {
      const currentAgent = deps.getPaneTerminalAgent(ptyId)
      const { shouldRetry, reservedTypes } = deps.discoveryRetries.finish(
        ptyId,
        currentAgent !== null
      )
      if (changed && currentAgent === 'antigravity') {
        options.onIdentified(reservedTypes)
      } else if (
        shouldRetry &&
        deps.getPty(ptyId)?.connected &&
        currentAgent === null &&
        deps.hasDeliverableMail(ptyId, reservedTypes)
      ) {
        deps.armDeliveryRecheck(ptyId, reservedTypes)
      }
    }
    void deps
      .refreshForegroundAgent(ptyId)
      .then(settle, () => settle(false))
      .catch(() => undefined)
    return
  }
  deps.discoveryRetries.reset(ptyId)
  if (hasQuietAntigravityComposer(pty, deps) && deps.isAgentSettledForDelivery(ptyId)) {
    // agy can omit status titles; its own ready paint must also authorize the notice's Enter.
    deps.markLiveIdleWithoutDelivering(ptyId, pty.lastOscTitle ?? '')
  } else {
    deps.armDeliveryRecheck(ptyId, options.reservedTypes)
  }
}
