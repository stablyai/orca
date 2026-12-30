import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  isFreshNonDoneAgentStatus
} from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { getSyntheticAgentTerminalTitle } from '../../../../shared/agent-status/title/synthetic-agent-title'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { getTuiAgentRestSignal } from '../../../../shared/agent-status/title/tui-agent-rest-signal'
import { detectExplicitIdleStatusFromTitle } from './terminal-wait-detection'
import { isOmpIdleStateTitle } from './omp-terminal-readiness'
import {
  hasQuietReadyRules,
  idleTitleRequiresQuiet,
  type AgentStateVerdict
} from '../../agent-state-rules/agent-state-rules-engine'
import { evaluateHookTurn, type TuiIdleHookTurn } from './tui-idle-hook-lane'

/** Rank authoritative hooks, blocked tail, strong/quiet readiness, first-party working, then sustained weak readiness.
 * Name-only idle is also emitted mid-turn (#6011); weak verdicts need a rendered-screen poll, and screen vetoes override every ready tier.
 * Derive from retained evidence: graph sync rebuilds leaves and would drop separate provenance fields. */

export type TuiIdleEvidenceRecord = {
  lastAgentStatus: AgentStatus | null
  lastOutputAt: number | null
  lastOscTitle?: string | null
}

export type FirstPartyAgentStatus = {
  state: AgentStatusState
  updatedAt: number
  sessionBoundary?: boolean
  programAtRest?: boolean
  programSignInRequiredSince?: number
} | null

/** agy shows its sign-in splash at startup, then signs itself in (#28348); only a lasting block is real. */
export const PROGRAM_SIGN_IN_BLOCK_PERSIST_MS = 3_000

/** Tier 1: an idle marker the agent put in a title itself. */
export function hasExplicitIdleTitle(record: TuiIdleEvidenceRecord): boolean {
  const title = record.lastOscTitle
  return Boolean(title && detectExplicitIdleStatusFromTitle(title) === 'idle')
}

/** Session boundaries prove a new session awaits input; program OSC 7501 done also proves rest. Ordinary hook done belongs only to the authoritative hook lane. */
export function hasFreshDoneFirstPartyStatus(
  status: FirstPartyAgentStatus,
  staleAfterMs = AGENT_STATUS_STALE_AFTER_MS
): boolean {
  if (
    status?.state !== 'done' ||
    (status.sessionBoundary !== true && status.programAtRest !== true)
  ) {
    return false
  }
  return Date.now() - status.updatedAt <= staleAfterMs
}

/** Tier 2: the agent's own status stream says this turn is still open. */
export function hasFreshWorkingFirstPartyStatus(status: FirstPartyAgentStatus): boolean {
  return isFreshNonDoneAgentStatus(status ?? undefined)
}

/** Rules decide whether name-only titles need quiet corroboration. Agents with explicit hook-ready titles do; name-only rest reporters such as Grok may repaint forever and cannot require quiet. */
export function nameOnlyIdleNeedsCorroboration(
  agent: TuiAgent | null | undefined,
  title?: string | null
): boolean {
  // Why the title fallback: an adopted pane carries no launch metadata, but its
  // name-only title is exactly the thing that names the agent.
  const resolved = agent ?? (title ? resolveTerminalTitlePolicyAgentType(title) : null)
  if (!isTuiAgent(resolved)) {
    return false
  }
  return (
    idleTitleRequiresQuiet(resolved) ?? getSyntheticAgentTerminalTitle(resolved, 'done') !== null
  )
}

/** Tier 3: a title-derived idle, usable only once the stream has also gone quiet. */
export function hasSustainedTitleIdle(
  record: TuiIdleEvidenceRecord,
  agent: TuiAgent | null | undefined,
  quiescenceMs: number,
  launchReadiness = false,
  commandPainted: () => boolean = () => true
): boolean {
  if (record.lastAgentStatus !== 'idle') {
    return false
  }
  // Launch readiness always needs corroboration: shell auto-titles name agents before their TUI can accept input.
  if (!launchReadiness && !nameOnlyIdleNeedsCorroboration(agent, record.lastOscTitle)) {
    // The title is the only rest signal this agent emits, so there is nothing to wait for.
    return true
  }
  // No output clock means no corroboration for name-only titles; await stronger evidence or timeout (#6011).
  return hasQuietPaintedOutput(record, quiescenceMs, commandPainted)
}

/** Why paint too: a shell auto-title names the agent at exec, so a slow boot that has drawn
 *  nothing yet is quiet under its name long before its composer exists (STA-2380). */
function hasQuietPaintedOutput(
  record: TuiIdleEvidenceRecord,
  quiescenceMs: number,
  commandPainted: () => boolean
): boolean {
  return hasQuietOutput(record, quiescenceMs) && commandPainted()
}

/** Why a missing clock is not quiet: an adopted or restored pane cannot measure it. */
export function hasQuietOutput(
  record: Pick<TuiIdleEvidenceRecord, 'lastOutputAt'>,
  quiescenceMs: number
): boolean {
  return record.lastOutputAt !== null && Date.now() - record.lastOutputAt >= quiescenceMs
}

/** Closed lanes require stronger rest evidence; after-paint lanes require agent output beyond shell echo; open unknown panes may settle without an output clock. */
export type QuietForegroundLane = 'closed' | 'after-paint' | 'open'

export function quietForegroundLaneForTerminalAgent(
  agent: TerminalAgent | null | undefined
): QuietForegroundLane {
  if (!isTuiAgent(agent)) {
    return 'open'
  }
  return getTuiAgentRestSignal(agent) === 'none' ? 'after-paint' : 'closed'
}

export type TuiIdleEvaluationInput = {
  record: TuiIdleEvidenceRecord
  /** Tier 0: a blocking prompt in the line tail. */
  readTailBlockedReason: () => RuntimeTerminalWaitBlockedReason | null
  /** Defer multi-KB body scans until the cheaper memoized title check fails. */
  readPositiveBodyEvidence: () => boolean
  /** Tier 1b body evidence: a Muse ready screen, or a rule-file one held to quiet. Thunk, as above. */
  readQuietReadyBodyEvidence: () => boolean
  /** The agent's own rules' answer; any answer shuts the lanes that cannot see its screen. */
  readAgentRuleVerdict: () => AgentStateVerdict | null
  /** Whether an overlay on the agent's screen refuses input; null with no rule or no screen. */
  readScreenInputVeto: () => boolean | null
  /** Antigravity only: whether the trusted screen matches an idle-composer rule with no interactive dialog. */
  readAntigravityIdleComposer?: () => boolean
  /** Whether a caught-up cursor shows a typed draft in the composer, holding ready verdicts. */
  readComposerHoldsDraft?: () => boolean
  /** Reused-pane waits only: Claude's or Antigravity's caught-up empty composer, painted by the running command. */
  readReusableComposer?: () => boolean
  readLaunchUnexpectedComposerText?: () => boolean
  /** Whether the tail rests at a screen where a human must sign in (agy's login menu). */
  readProgramSignInWaitScreen: () => boolean
  /** Whether the screen or tail is actively showing agy's transient `Signing in...` splash. */
  readProgramSigningIn?: () => boolean
  /** When the PTY's own current title was observed; null when it has none or no clock. */
  titleObservedAtEpochMs: number | null
  agent: TuiAgent | null | undefined
  firstPartyStatus: FirstPartyAgentStatus
  /** Tier 0: the hook server's fresh row for the pane, read only for an authoritative agent. */
  readHookTurn?: () => TuiIdleHookTurn | null
  quiescenceMs: number
  /** Waiting for a just-launched agent to open its composer, where a name-only title proves
   *  nothing until the stream goes quiet. */
  launchReadiness?: boolean
  /** Whether the running command has painted since the shell started it: the agent's own
   *  composer marker where it draws one (Claude), else any visible byte after the command-start
   *  marker; true when the shell sends no marker. Corroborates name-only titles alongside quiet. */
  readCommandPainted?: () => boolean
  /** The pane's idle status predates the command now running: like launch readiness, it counts only
   *  with that command's own quiet paint. */
  statusRetired?: boolean
}

export type TuiIdleVerdict =
  | { kind: 'blocked'; reason: RuntimeTerminalWaitBlockedReason }
  | { kind: 'ready-strong' }
  /** Settles only on the poll, after a rendered-screen read finds no blocker. */
  | { kind: 'ready-weak' }
  /** The agent says it is mid-turn: nothing may settle, and its screen is not read. */
  | { kind: 'working' }
  /** `recheckAt`: when time alone may settle it, sooner than the next poll sweep. */
  | { kind: 'pending'; quietForeground: QuietForegroundLane; recheckAt?: number }

const READY_STRONG: TuiIdleVerdict = { kind: 'ready-strong' }
const READY_WEAK: TuiIdleVerdict = { kind: 'ready-weak' }
const WORKING: TuiIdleVerdict = { kind: 'working' }
const PENDING_CLOSED: TuiIdleVerdict = { kind: 'pending', quietForeground: 'closed' }

/** Require quiet plus body evidence when titles do not announce rest (Muse/Codex). Scope reads so quoted screens from unrelated agents cannot settle the wait. */
export function hasQuietReadyScreen(
  record: TuiIdleEvidenceRecord,
  agent: TuiAgent | null | undefined,
  readBodyEvidence: () => boolean,
  quiescenceMs: number
): boolean {
  if (agent && agent !== 'muse' && !hasQuietReadyRules(agent)) {
    return false
  }
  // Why: same rule as the tier-3 lane — without an output clock there is no
  // corroboration available, so hold out instead of settling.
  if (!hasQuietOutput(record, quiescenceMs)) {
    return false
  }
  // Why last: a streaming pane never pays for the screen projection.
  return readBodyEvidence()
}

/** The one place the tiers are combined; every settle site branches only on the verdict. */
export function evaluateTuiIdle(input: TuiIdleEvaluationInput): TuiIdleVerdict {
  const verdict = rankTuiIdleEvidence(input)
  const ready = isTuiIdleReadyVerdict(verdict)
  // Why over the verdict rather than per lane: an overlay or sign-in splash refuses input whichever lane
  // would settle, and only a ready verdict pays for the screen read.
  if (ready && (input.readScreenInputVeto() === true || input.readProgramSigningIn?.() === true)) {
    return PENDING_CLOSED
  }
  if (input.launchReadiness && verdict.kind !== 'blocked' && verdict.kind !== 'working') {
    const quiet = hasQuietOutput(input.record, input.quiescenceMs)
    if ((ready || quiet) && input.readLaunchUnexpectedComposerText?.()) {
      return quiet ? { kind: 'blocked', reason: 'agent-unexpected-composer-text' } : PENDING_CLOSED
    }
  }
  return ready && input.readComposerHoldsDraft?.() === true ? PENDING_CLOSED : verdict
}

function antigravityIdleComposerReader(
  input: Pick<TuiIdleEvaluationInput, 'agent' | 'readAntigravityIdleComposer'>
): (() => boolean) | undefined {
  if (input.agent !== 'antigravity' || !input.readAntigravityIdleComposer) {
    return undefined
  }
  const read = input.readAntigravityIdleComposer
  let cached: boolean | undefined
  return () => (cached ??= read())
}

function isAntigravityNonModalFirstPartyWait(
  input: Pick<TuiIdleEvaluationInput, 'agent' | 'firstPartyStatus'>,
  isAntigravityIdleComposer: (() => boolean) | undefined
): boolean {
  return (
    input.agent === 'antigravity' &&
    input.firstPartyStatus?.state === 'waiting' &&
    isAntigravityIdleComposer?.() === true
  )
}

function rankTuiIdleEvidence(input: TuiIdleEvaluationInput): TuiIdleVerdict {
  const isAntigravityIdleComposer = antigravityIdleComposerReader(input)
  const hookVerdict = input.readHookTurn
    ? evaluateHookTurn(input.agent, input.readHookTurn, isAntigravityIdleComposer)
    : null
  if (hookVerdict) {
    return hookVerdict
  }
  const blockedReason = input.readTailBlockedReason()
  if (blockedReason) {
    return { kind: 'blocked', reason: blockedReason }
  }
  // Why fail fast: a signed-out agent (agy's login menu) swallows any prompt sent now and
  // stays blocked until a human signs in, so waiting out the timeout only hides why.
  const signInSince = input.firstPartyStatus?.programSignInRequiredSince
  if (signInSince !== undefined && hasFreshWorkingFirstPartyStatus(input.firstPartyStatus)) {
    const blockedAt = signInSince + PROGRAM_SIGN_IN_BLOCK_PERSIST_MS
    if (Date.now() < blockedAt) {
      return { kind: 'pending', quietForeground: 'closed', recheckAt: blockedAt }
    }
    const signInAgent =
      input.agent ??
      (input.record.lastOscTitle
        ? resolveTerminalTitlePolicyAgentType(input.record.lastOscTitle)
        : null)
    // Why scoped to agy: only agy's slow saved-credential sign-in spins under blocked:auth (#44603).
    return (signInAgent === 'antigravity' || input.readProgramSigningIn?.() === true) &&
      !input.readProgramSignInWaitScreen()
      ? PENDING_CLOSED
      : { kind: 'blocked', reason: 'agent-sign-in-prompt' }
  }
  // Qoder's title and Hermes's session-start hook can precede input readiness; require the composer.
  if (input.agent === 'qoder' || input.agent === 'qoder-cn' || input.agent === 'hermes') {
    if (
      hasFreshWorkingFirstPartyStatus(input.firstPartyStatus) ||
      input.record.lastAgentStatus === 'working'
    ) {
      // Hermes' blocked/waiting hooks leave the decision to the screen.
      if (
        input.agent === 'hermes' &&
        input.firstPartyStatus?.state !== 'working' &&
        input.record.lastAgentStatus !== 'working'
      ) {
        return PENDING_CLOSED
      }
      return WORKING
    }
    return input.readPositiveBodyEvidence() ? READY_STRONG : PENDING_CLOSED
  }
  // Vibe's OSC 7501 says working while a queued prompt awaits its turn under a spinner-free
  // composer; on Windows it sends none and its composer rule decides alone (#56911).
  if (
    input.agent === 'mistral-vibe' &&
    ((input.firstPartyStatus?.state === 'working' &&
      hasFreshWorkingFirstPartyStatus(input.firstPartyStatus)) ||
      input.record.lastAgentStatus === 'working')
  ) {
    return WORKING
  }
  // CodeBuddy sets its `✳ <topic>` title before its input box mounts; a launch waits for quiet paint (#86421).
  const readyMayPrecedeInput = input.agent === 'codebuddy' && input.launchReadiness
  // Both settle at tier 1; prefer memoized title lookup over a multi-KB body scan.
  if (
    !readyMayPrecedeInput &&
    (hasExplicitIdleTitle(input.record) || input.readPositiveBodyEvidence())
  ) {
    return READY_STRONG
  }
  // Why beside the title lane, not after the veto: both are tier 1, and a first-party `done`
  // and a fresh `working` cannot both hold — the same row carries one state.
  if (hasFreshDoneFirstPartyStatus(input.firstPartyStatus)) {
    // Kimi reports idle before its input box mounts and drops a paste sent then (#39594).
    const quiet = hasQuietOutput(input.record, input.quiescenceMs)
    return input.agent === 'kimi' && input.launchReadiness && !quiet ? PENDING_CLOSED : READY_STRONG
  }
  if (
    hasFreshWorkingFirstPartyStatus(input.firstPartyStatus) &&
    !isAntigravityNonModalFirstPartyWait(input, isAntigravityIdleComposer)
  ) {
    // Why blocked/waiting stays pending: the agent says it is waiting on the user, which is
    // when a dialog is on screen, so the screen read must still run.
    return input.firstPartyStatus?.state === 'working' ? WORKING : PENDING_CLOSED
  }
  // OMP titles idle before setup opens; require title age and a readable screen clear of the wizard. Output quiet cannot work because paste-mode keepalives repeat each second.
  if (input.agent === 'omp' && isOmpIdleStateTitle(input.record.lastOscTitle)) {
    return input.titleObservedAtEpochMs !== null &&
      Date.now() - input.titleObservedAtEpochMs >= input.quiescenceMs &&
      input.readScreenInputVeto() === false
      ? READY_STRONG
      : PENDING_CLOSED
  }
  // First-party working outranks body inference; quiet body can outrank a stale spinner title because live spinners keep emitting output.
  if (
    hasQuietReadyScreen(
      input.record,
      input.agent,
      input.readQuietReadyBodyEvidence,
      input.quiescenceMs
    )
  ) {
    return READY_STRONG
  }
  if (input.record.lastAgentStatus === 'working') {
    return WORKING
  }
  // Screen rules veto weak name/process guesses and replace sustained-title inference.
  const ruled = input.readAgentRuleVerdict()
  if (ruled !== null) {
    return isSettledWeakIdle(
      ruled,
      input.record,
      input.quiescenceMs,
      input.launchReadiness || input.statusRetired,
      input.readCommandPainted
    ) ||
      (input.agent === 'antigravity' &&
        ruled.ruleId === 'composer_not_shown' &&
        hasQuietOutput(input.record, input.quiescenceMs) &&
        input.readReusableComposer?.() === true)
      ? READY_WEAK
      : PENDING_CLOSED
  }
  if (
    hasSustainedTitleIdle(
      input.record,
      input.agent,
      input.quiescenceMs,
      input.launchReadiness || input.statusRetired,
      input.readCommandPainted
    )
  ) {
    return READY_WEAK
  }
  // A reused Claude can take a brief at its empty composer while its title still names the wrapper.
  if (
    input.agent !== 'antigravity' &&
    input.record.lastAgentStatus === null &&
    input.readReusableComposer?.()
  ) {
    return READY_WEAK
  }
  return {
    kind: 'pending',
    quietForeground:
      input.record.lastAgentStatus === null
        ? quietForegroundLaneForTerminalAgent(input.agent)
        : 'closed'
  }
}

// Why launch readiness asks quiet of every weak idle: those rules read a name-only title, which a
// shell auto-title writes before the TUI mounts, as in the sustained-title lane.
function isSettledWeakIdle(
  verdict: AgentStateVerdict,
  record: TuiIdleEvidenceRecord,
  quiescenceMs: number,
  launchReadiness = false,
  commandPainted: () => boolean = () => true
): boolean {
  return (
    verdict.state === 'idle' &&
    verdict.strength === 'weak' &&
    ((!verdict.requiresQuiet && !launchReadiness) ||
      hasQuietPaintedOutput(record, quiescenceMs, commandPainted))
  )
}

export function isTuiIdleReadyVerdict(verdict: TuiIdleVerdict): boolean {
  return verdict.kind === 'ready-strong' || verdict.kind === 'ready-weak'
}
