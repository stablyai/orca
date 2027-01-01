import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  isMailboxTerminalTakingInput,
  type OrchestrationMailboxTerminal
} from '../../orchestration/mailbox/routing/mailbox-owner'
import {
  mergeDeferredReservedTypesByMailbox,
  type DeferredReservedTypesByMailbox
} from '../../orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  dismissAntigravityMailAnnouncement,
  type AntigravityMailAnnouncementDismissDeps
} from './antigravity-mail-announcement-dismiss'
import {
  isClaudeRestingAtEmptyComposer,
  readClaudeHookTurn,
  runsClaude
} from './claude-mail-composer'
import {
  isCommandCodeScreenSettled,
  isScreenIdleAgent,
  showsQuietCommandCodeComposer
} from './command-code-mail-composer'
import { hasKimiEndedTurn, isKimiAtEmptyComposer } from './kimi-mail-turn-end'
import type { RuledScreen } from './screen-input-veto'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { hasQuietReadyScreen } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const MAX_DISCOVERY_ATTEMPTS = 3
const MAX_SCREEN_IDLE_REFUSALS = 3

/** Agents whose idle a shell they exit to can inherit, so mail needs a fresh foreground read naming them. */
function needsNamedForeground(
  agent: TerminalAgent | null
): agent is 'claude' | 'claude-agent-teams' | 'command-code' | 'kimi' {
  return isScreenIdleAgent(agent) || agent === 'kimi' || runsClaude(agent)
}

// agy and Command Code omit status titles, Claude's can be turned off, and Kimi's prompt marks end its own status; Codex reports OSC 7501 only on change, so it is silent at rest after a reattach.
function isStatuslessAtRestAgent(
  ptyId: string,
  agent: TerminalAgent | null,
  deps: Pick<QuietComposerDeps, 'hostReadsForeground'>
): agent is 'antigravity' | 'claude' | 'claude-agent-teams' | 'codex' | 'command-code' | 'kimi' {
  return (
    agent === 'antigravity' ||
    agent === 'codex' ||
    (needsNamedForeground(agent) && deps.hostReadsForeground(ptyId))
  )
}

/** Its foreground reads never named the agent, so its ready screen admits nothing until new mail. */
export function isScreenIdleRefused(
  pty: Pick<RuntimePtyWorktreeRecord, 'screenIdleRefusals'>
): boolean {
  return (pty.screenIdleRefusals ?? 0) >= MAX_SCREEN_IDLE_REFUSALS
}

/** Tracks bounded foreground-agent discovery attempts per PTY with per-attempt tokens so stale
 *  completions never clobber newer attempts and plain shells never poll indefinitely. */
export class StatuslessAgentDiscoveryRetries {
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

export type QuietComposerDeps = {
  getPaneTerminalAgent: (ptyId: string) => TerminalAgent | null
  /** False where no foreground read can name an agent: WSL panes and Windows SSH hosts. */
  hostReadsForeground: (ptyId: string) => boolean
  readCaughtUpRuledScreen: (ptyId: string) => RuledScreen | null
  tuiIdleEvidenceSource: TuiIdleEvidenceSource
}

export type StatuslessMailAdmissionDeps = QuietComposerDeps & {
  getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
  hasDeliverableMail: (ptyId: string, reservedByMailbox?: DeferredReservedTypesByMailbox) => boolean
  refreshForegroundAgent: (ptyId: string) => Promise<boolean>
  isAgentSettledForDelivery: (ptyId: string) => boolean
  markLiveIdleWithoutDelivering: (ptyId: string, title: string) => void
  armDeliveryRecheck: (ptyId: string, reservedByMailbox?: DeferredReservedTypesByMailbox) => void
  /** Offers it once, when the pane's text next goes quiet; `screenSettled` when it already is. */
  armDeliveryRecheckOnQuietText: (
    ptyId: string,
    screenSettled: boolean,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ) => void
  discoveryRetries: StatuslessAgentDiscoveryRetries
}

function isStatuslessPty(
  pty: Pick<RuntimePtyWorktreeRecord, 'lastAgentStatusObservedLive' | 'lastAgentStatus'>
): boolean {
  return !pty.lastAgentStatusObservedLive || pty.lastAgentStatus === null
}

/** Whether a statusless agy, Codex or Command Code pane shows its own quiet, caught-up ready composer,
 *  or Claude or Kimi ended its turn at its empty one. */
function hasQuietStatuslessComposer(
  pty: RuntimePtyWorktreeRecord,
  deps: QuietComposerDeps
): boolean {
  const agent = deps.getPaneTerminalAgent(pty.ptyId)
  if (
    !isStatuslessAtRestAgent(pty.ptyId, agent, deps) ||
    !deps.readCaughtUpRuledScreen(pty.ptyId)
  ) {
    return false
  }
  if (runsClaude(agent)) {
    return isClaudeRestingAtEmptyComposer(pty, deps.tuiIdleEvidenceSource)
  }
  if (agent === 'kimi') {
    return isKimiAtEmptyComposer(pty, deps.tuiIdleEvidenceSource)
  }
  if (isScreenIdleAgent(agent)) {
    return showsQuietCommandCodeComposer(pty, deps.tuiIdleEvidenceSource)
  }
  const evidence = ptyTuiIdleEvidence(deps.tuiIdleEvidenceSource, pty, () =>
    readTerminalWaitText(pty)
  )
  return hasQuietReadyScreen(
    evidence.record,
    agent,
    evidence.readQuietReadyBodyEvidence,
    evidence.quiescenceMs
  )
}

/** Whether a receipt may call the pane ready for mail. A screen idle may not once a foreground read
 *  failed to name its agent, until one does. */
export function isPaneTakingMail(
  terminal: OrchestrationMailboxTerminal,
  pty: RuntimePtyWorktreeRecord | undefined,
  deps: QuietComposerDeps
): boolean {
  if (!pty || (!pty.screenIdleAgent && !isStatuslessPty(pty))) {
    return isMailboxTerminalTakingInput(terminal)
  }
  if (pty.screenIdleUnnamed && needsNamedForeground(deps.getPaneTerminalAgent(pty.ptyId))) {
    return false
  }
  return Boolean(pty.screenIdleAgent) || hasQuietStatuslessComposer(pty, deps)
}

type StatuslessMailPreparationOptions = {
  freshTrigger: boolean
  reservedByMailbox?: DeferredReservedTypesByMailbox
  onIdentified: (reservedByMailbox?: DeferredReservedTypesByMailbox) => void
}

/** Admit a statusless agy, Claude, Codex, Command Code or Kimi terminal with deliverable mail once its quiet composer settles,
 *  or arm a recheck / bounded foreground discovery when it is not ready or not yet identified. */
function prepareUnverifiedStatuslessMail(
  ptyId: string,
  deps: StatuslessMailAdmissionDeps,
  options: StatuslessMailPreparationOptions
): void {
  const pty = deps.getPty(ptyId)
  if (!pty?.connected || !isStatuslessPty(pty)) {
    return
  }
  const agent = deps.getPaneTerminalAgent(ptyId)
  if (agent !== null && !isStatuslessAtRestAgent(ptyId, agent, deps)) {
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
      if (isStatuslessAtRestAgent(ptyId, currentAgent, deps)) {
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
  if (options.freshTrigger) {
    pty.screenIdleRefusals = 0
  }
  if (isScreenIdleRefused(pty)) {
    return
  }
  // Mid-turn, its turn-end hook offers the mail again.
  if (
    (agent === 'kimi' && !hasKimiEndedTurn(pty, deps.tuiIdleEvidenceSource)) ||
    (runsClaude(agent) &&
      readClaudeHookTurn(ptyId, deps.tuiIdleEvidenceSource)?.state === 'working')
  ) {
    return
  }
  // Read first: a screen that settles between the two reads must be read again.
  const readsScreenIdle = isScreenIdleAgent(agent)
  const screenSettled =
    readsScreenIdle && isCommandCodeScreenSettled(pty, deps.tuiIdleEvidenceSource)
  const composerReady = hasQuietStatuslessComposer(pty, deps)
  if (composerReady && deps.isAgentSettledForDelivery(ptyId)) {
    // With no live status, the agent's own ready paint must also authorize the notice's Enter.
    deps.markLiveIdleWithoutDelivering(ptyId, pty.lastOscTitle ?? '')
    // Agent Teams runs Claude itself, so Claude is who the foreground names.
    pty.screenIdleAgent = runsClaude(agent) ? 'claude' : needsNamedForeground(agent) ? agent : null
  } else if (readsScreenIdle && !composerReady) {
    deps.armDeliveryRecheckOnQuietText(ptyId, screenSettled, options.reservedByMailbox)
  } else {
    // None of agy, Claude, Codex and Kimi reports its draft or dialog clearing, so poll the held pane until it reads ready.
    deps.armDeliveryRecheck(ptyId, options.reservedByMailbox)
  }
}

/** Run agy's pre-delivery announcement dismissal and statusless-pane admission together. */
export function prepareStatuslessMailForDelivery(
  ptyId: string,
  deps: StatuslessMailAdmissionDeps & AntigravityMailAnnouncementDismissDeps,
  options: StatuslessMailPreparationOptions
): void {
  dismissAntigravityMailAnnouncement(ptyId, deps, options.reservedByMailbox)
  prepareUnverifiedStatuslessMail(ptyId, deps, options)
}
