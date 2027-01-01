// Writes a Claude permission mode, falling back where Claude refuses Full access or Approve for
// me, and records what Claude accepted or refused for its process.

import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { claudePermissionPickHolds, recordClaudeBuildMode } from './claude-permission-picks'
import type {
  ClaudeAutoUnsettled,
  ClaudeBypassRefusal,
  ClaudeSession
} from '../claude-structured-session-state'
import { claudeLeftUnanswered } from '../../sdk-transport/claude-agent-sdk-control-requests'
import {
  claudeAllowedPermissionMode,
  claudeAutoRetryDue,
  claudeBypassRefused,
  claudeOwesFullAccessFallback,
  type ClaudeBypassFacts
} from './claude-full-access-refusal'
import { isPlainRecord } from '#shared/validation/plain-record'
import { errorMessage } from '#shared/errors/error-message'

function causeField(error: unknown, field: string): unknown {
  const cause: unknown = error instanceof Error ? error.cause : undefined
  return isPlainRecord(cause) ? cause[field] : undefined
}

// Claude's answers to `set_permission_mode bypassPermissions` it can't apply.
const CLAUDE_BYPASS_REFUSALS: readonly [ClaudeBypassRefusal, string, RegExp][] = [
  ['settings', 'bypass_disabled', /bypassPermissions because it is disabled by settings/],
  ['restricted', 'bypass_restricted', /bypassPermissions not supported in restricted mode/],
  ['not-launched', 'bypass_not_launched', /session was not launched with --dangerously-skip/]
]

// Claude refuses auto for its settings (lasting), or for availability, the model, Fast mode or
// its circuit breaker (which can change, so a later send asks again).
const CLAUDE_AUTO_REFUSAL = /Cannot set permission mode to auto/
const CLAUDE_AUTO_SETTINGS_REFUSAL = /auto mode disabled by settings/

type ClaudeRefusal =
  | { kind: 'bypass'; reason: ClaudeBypassRefusal }
  | { kind: 'auto-settings' }
  | { kind: 'auto-for-now'; code: unknown }

function claudeRefusal(error: unknown): ClaudeRefusal | null {
  if (!(error instanceof Error)) {
    return null
  }
  const code = causeField(error, 'errorCode')
  for (const [reason, refusalCode, message] of CLAUDE_BYPASS_REFUSALS) {
    if (code === refusalCode || message.test(error.message)) {
      return { kind: 'bypass', reason }
    }
  }
  if (code === 'auto_mode_settings' || CLAUDE_AUTO_SETTINGS_REFUSAL.test(error.message)) {
    return { kind: 'auto-settings' }
  }
  return (typeof code === 'string' && code.startsWith('auto_mode')) ||
    CLAUDE_AUTO_REFUSAL.test(error.message)
    ? { kind: 'auto-for-now', code }
    : null
}

/** Claude's refusal of bypass for this process, if the error is one. */
export function claudeBypassRefusalOf(error: unknown): ClaudeBypassRefusal | null {
  const refusal = claudeRefusal(error)
  return refusal?.kind === 'bypass' ? refusal.reason : null
}

// Availability and the circuit breaker pass with time; asking sooner only repeats the refusal.
const CLAUDE_AUTO_RETRY_MS = 60_000
// An unanswered switch is asked again soon, without making every input wait on it.
const CLAUDE_AUTO_UNANSWERED_RETRY_MS = 10_000

function claudeAutoUnsettled(
  session: ClaudeBypassFacts,
  code: unknown,
  now: number
): ClaudeAutoUnsettled {
  const options = session.appliedInputOptions
  return code === 'auto_mode_model'
    ? { kind: 'model', model: options?.get('model') }
    : code === 'auto_mode_fast_mode'
      ? { kind: 'fast-mode', fastMode: options?.get('fastMode') }
      : { kind: 'time', retryAt: now + CLAUDE_AUTO_RETRY_MS }
}

/** The modes to write in order, the last one Claude accepts winning (Claude answers them in the
 *  order sent): a step whose answer is unknown goes out right behind its fallback, and the
 *  fallback always opens with Ask, so a refusal never needs a late write that could land after a
 *  newer choice. */
function claudePermissionModeLadder(
  session: ClaudeBypassFacts,
  mode: PermissionMode
): PermissionMode[] {
  if (mode !== 'bypassPermissions') {
    return [claudeAllowedPermissionMode(session, mode)]
  }
  const bypassKnown =
    session.bypassDisabled !== undefined ||
    session.bypassAccepted === true ||
    session.firstRootInit?.permissionMode === 'bypassPermissions' ||
    claudeBypassRefused(session)
  if (bypassKnown && !claudeBypassRefused(session)) {
    return ['bypassPermissions']
  }
  const fallback: PermissionMode[] =
    session.autoDisabled === true ||
    (session.autoUnsettled !== undefined && !claudeAutoRetryDue(session))
      ? ['default']
      : ['default', 'auto']
  return bypassKnown ? fallback : [...fallback, 'bypassPermissions']
}

/** Marks a new permission mode request; a pending fallback for an older one no longer writes. */
export function claimClaudePermissionModeRequest(session: ClaudeBypassFacts): number {
  session.permissionModeRequests = (session.permissionModeRequests ?? 0) + 1
  return session.permissionModeRequests
}

/** A switch that went unanswered after Claude accepted an earlier step: Claude runs `accepted`
 *  or a later step, so it has left any mode before the request. */
export class ClaudePermissionModeUnsettled extends Error {
  constructor(
    readonly accepted: PermissionMode,
    cause: unknown
  ) {
    super(errorMessage(cause), { cause })
    this.name = 'ClaudePermissionModeUnsettled'
  }
}

function recordClaudeModeAccepted(session: ClaudeBypassFacts, step: PermissionMode): void {
  if (step === 'bypassPermissions') {
    session.bypassDisabled = false
    session.bypassAccepted = true
    session.bypassRefusal = undefined
  } else if (step === 'auto') {
    session.autoDisabled = false
    session.autoUnsettled = undefined
  }
}

function recordClaudeModeRefused(
  session: ClaudeBypassFacts,
  refusal: ClaudeRefusal,
  now: number
): void {
  if (refusal.kind === 'bypass') {
    session.bypassDisabled = true
    session.bypassRefusal = refusal.reason
  } else if (refusal.kind === 'auto-settings') {
    session.autoDisabled = true
    session.autoUnsettled = undefined
  } else {
    session.autoUnsettled = claudeAutoUnsettled(session, refusal.code, now)
  }
}

/** Claude's refusal of this step; null when the failure doesn't say Claude refused it. */
function claudeStepRefusal(
  error: unknown,
  step: PermissionMode,
  fallbackAuto: boolean
): ClaudeRefusal | null {
  if (claudeLeftUnanswered(error)) {
    return null
  }
  // An answer Orca doesn't know refuses the fallback's auto for now.
  const refusal =
    claudeRefusal(error) ??
    (fallbackAuto ? ({ kind: 'auto-for-now', code: undefined } as const) : null)
  return refusal && (refusal.kind === 'bypass') === (step === 'bypassPermissions') ? refusal : null
}

type ClaudeModeAnswers = {
  applied: PermissionMode | null
  /** The last refusal after the applied step. */
  lastRefusal: unknown
  /** A failure after the applied step that leaves open which mode Claude runs. */
  unexpected: { error: unknown } | null
  autoForNow: boolean
  /** Every mode refused so far, earlier rounds included. */
  refused: Set<PermissionMode>
}

/** Records every answer before any error is thrown, so later steps' facts survive. */
function recordClaudeModeAnswers(
  session: ClaudeBypassFacts,
  mode: PermissionMode,
  ladder: readonly PermissionMode[],
  writes: readonly PromiseSettledResult<unknown>[],
  refusedBefore: ReadonlySet<PermissionMode>
): ClaudeModeAnswers {
  const now = Date.now()
  const answers: ClaudeModeAnswers = {
    applied: null,
    lastRefusal: null,
    unexpected: null,
    autoForNow: false,
    refused: new Set(refusedBefore)
  }
  for (const [index, write] of writes.entries()) {
    const step = ladder[index]
    if (write.status === 'fulfilled') {
      // Claude runs the mode it accepted last, whatever failed before it.
      answers.applied = step
      answers.lastRefusal = null
      answers.unexpected = null
      recordClaudeModeAccepted(session, step)
      continue
    }
    const fallbackAuto = step === 'auto' && mode === 'bypassPermissions'
    const refusal = claudeStepRefusal(write.reason, step, fallbackAuto)
    if (refusal) {
      answers.lastRefusal = write.reason
      answers.refused.add(step)
      answers.autoForNow ||= refusal.kind === 'auto-for-now'
      recordClaudeModeRefused(session, refusal, now)
      continue
    }
    answers.unexpected = { error: write.reason }
    if (fallbackAuto) {
      // No answer leaves the mode unknown, so auto is asked again shortly.
      answers.autoForNow = true
      session.autoUnsettled = { kind: 'time', retryAt: now + CLAUDE_AUTO_UNANSWERED_RETRY_MS }
    }
  }
  return answers
}

/** Asks for the mode Claude allows and resolves to the mode applied, remembering what Claude
 *  accepted or refused for this process. Claude rereads its settings, so bypass or auto it
 *  allowed earlier can be refused later; that refusal is followed by the fallback, and a
 *  refusal with no fallback left is the caller's error. */
export async function setClaudeAllowedPermissionMode(
  session: ClaudeBypassFacts & {
    connection: Pick<ClaudeSession['connection'], 'setPermissionMode'>
  },
  mode: PermissionMode,
  options?: { timeoutMs?: number },
  refusedBefore: ReadonlySet<PermissionMode> = new Set()
): Promise<PermissionMode> {
  const ladder = claudePermissionModeLadder(session, mode)
  const request = claimClaudePermissionModeRequest(session)
  const writes = await Promise.allSettled(
    ladder.map((step) => session.connection.setPermissionMode(step, options))
  )
  const { applied, lastRefusal, unexpected, autoForNow, refused } = recordClaudeModeAnswers(
    session,
    mode,
    ladder,
    writes,
    refusedBefore
  )
  if (unexpected) {
    throw applied === null
      ? unexpected.error
      : new ClaudePermissionModeUnsettled(applied, unexpected.error)
  }
  // Auto refused for a reason that can pass: whatever Claude accepted stands for now, and the
  // fallback stays owed so a later send asks for auto again once that can change the answer.
  if (applied !== null && (lastRefusal === null || autoForNow)) {
    return applied
  }
  const next = claudeAllowedPermissionMode(session, mode)
  if (applied === next) {
    return applied
  }
  if (refused.has(next) || refused.size > 2) {
    throw lastRefusal
  }
  // A newer request (Plan, another Build) has gone out since: its answer decides the mode.
  if (session.permissionModeRequests !== request) {
    if (applied !== null) {
      return applied
    }
    throw lastRefusal
  }
  // Only a refusal of a mode allowed earlier gets here; each one is a new fact.
  return setClaudeAllowedPermissionMode(session, mode, options, refused)
}

/** Records Claude's first root init on the live session. A turn that shows a Full access chat
 *  running outside Full access with no fallback settled switches to it now, so its tools run in
 *  the fallback rather than in Ask. */
export function observeClaudeRootInit(
  session:
    | (Parameters<typeof setClaudeAllowedPermissionMode>[0] &
        Parameters<typeof claudeOwesFullAccessFallback>[0] &
        Pick<ClaudeSession, 'permissionPick' | 'appliedInputOptions'>)
    | null
    | undefined,
  firstRootInit: ClaudeSession['firstRootInit']
): void {
  if (!session) {
    return
  }
  session.firstRootInit ??= firstRootInit
  if (!claudeBypassRefused(session) || !claudeOwesFullAccessFallback(session)) {
    return
  }
  const holds = claudePermissionPickHolds(session)
  setClaudeAllowedPermissionMode(session, 'bypassPermissions').then(
    (mode) => recordClaudeBuildMode(session, holds, mode),
    () => recordClaudeBuildMode(session, holds, null)
  )
}
