import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import {
  mergeDeferredReservedTypesByMailbox,
  type DeferredReservedTypesByMailbox
} from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  dismissAntigravityMailAnnouncement,
  type AntigravityMailAnnouncementDismissDeps
} from './antigravity-mail-announcement-dismiss'
import type { RuledScreen } from './screen-input-veto'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { hasQuietReadyScreen } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const MAX_DISCOVERY_ATTEMPTS = 3

/** Tracks bounded foreground-agent discovery attempts per PTY with per-attempt tokens so stale
 *  completions never clobber newer attempts and plain shells never poll indefinitely. */
export class AntigravityDiscoveryRetries {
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

export type AntigravityQuietComposerDeps = {
  getPaneTerminalAgent: (ptyId: string) => TerminalAgent | null
  readCaughtUpRuledScreen: (ptyId: string) => RuledScreen | null
  tuiIdleEvidenceSource: TuiIdleEvidenceSource
}

export type AntigravityMailAdmissionDeps = AntigravityQuietComposerDeps & {
  getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  hasDeliverableMail: (ptyId: string, reservedByMailbox?: DeferredReservedTypesByMailbox) => boolean
  refreshForegroundAgent: (ptyId: string) => Promise<boolean>
  isAgentSettledForDelivery: (ptyId: string) => boolean
  markLiveIdleWithoutDelivering: (ptyId: string, title: string) => void
  armDeliveryRecheck: (ptyId: string, reservedByMailbox?: DeferredReservedTypesByMailbox) => void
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

type AntigravityMailPreparationOptions = {
  freshTrigger: boolean
  reservedByMailbox?: DeferredReservedTypesByMailbox
  onIdentified: (reservedByMailbox?: DeferredReservedTypesByMailbox) => void
}

/** Admit a statusless Antigravity terminal with deliverable mail once its quiet composer settles,
 *  or arm a recheck / bounded foreground discovery when it is not ready or not yet identified. */
export function prepareUnverifiedAntigravityMail(
  ptyId: string,
  deps: AntigravityMailAdmissionDeps,
  options: AntigravityMailPreparationOptions
): void {
  const pty = deps.getPty(ptyId)
  if (!pty?.connected) {
    return
  }
  const statusless = isStatuslessPty(pty)
  const agent = deps.getPaneTerminalAgent(ptyId)
  if (!statusless && (agent !== null || deps.isAgentSettledForDelivery(ptyId))) {
    return
  }
  if (agent !== 'antigravity' && agent !== null) {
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
      const currentPty = deps.getPty(ptyId)
      if (
        currentAgent === 'antigravity' ||
        (currentPty && !isStatuslessPty(currentPty) && currentAgent !== null)
      ) {
        options.onIdentified(reservedByMailbox)
      } else if (
        shouldRetry &&
        currentPty?.connected &&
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
  if (!statusless) {
    return
  }
  deps.discoveryRetries.reset(ptyId)
  if (hasQuietAntigravityComposer(pty, deps) && deps.isAgentSettledForDelivery(ptyId)) {
    // agy can omit status titles; its own ready paint must also authorize the notice's Enter.
    deps.markLiveIdleWithoutDelivering(ptyId, pty.lastOscTitle ?? '')
  } else {
    deps.armDeliveryRecheck(ptyId, options.reservedByMailbox)
  }
}

/** Run Antigravity's pre-delivery announcement dismissal and statusless-pane admission together. */
export function prepareAntigravityMailForDelivery(
  ptyId: string,
  deps: AntigravityMailAdmissionDeps & AntigravityMailAnnouncementDismissDeps,
  options: AntigravityMailPreparationOptions
): void {
  dismissAntigravityMailAnnouncement(ptyId, deps, options.reservedByMailbox)
  prepareUnverifiedAntigravityMail(ptyId, deps, options)
}
