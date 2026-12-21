import {
  currentCodexLogin,
  type CodexRefillCheck
} from '../../../codex/structured/launch/codex-refill-login'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { AgentSessionPreDispatchError } from '../operations/structured-agent-session-operation-settlement'
import {
  attemptIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import { usageLimitContinueMutation } from './structured-agent-session-usage-limit-continue-message'
import {
  usageLimitCutContinuable,
  activeUsageLimitCut,
  type UsageLimitContinueAttempt
} from './structured-agent-session-usage-limit-disposition'

/** Sends per 10 s pass; 64 limited chats freed by one reset start over about 5 minutes. */
const USAGE_LIMIT_CONTINUE_SENDS_PER_PASS = 2
/** Restarts counted at once before the next stopped chat waits. Work Orca did not restart never
 *  counts: a host busier than this would hold a stopped chat for good. */
const USAGE_LIMIT_CONTINUE_MAX_RESTARTS = 12
/** One idle reading can fall between a turn's writes; a restart is done once it stays idle this long. */
const USAGE_LIMIT_RESTART_IDLE_MS = 5000
/** A restart waiting on a person or a background task never reads idle; it stops counting here. */
const USAGE_LIMIT_RESTART_HOLD_MS = 10 * 60_000

export type UsageLimitRestart = { at: number; idleSince?: number }

export type UsageLimitContinueSendCut = HostUsageLimitCut & {
  resetsAt: number
  turnEndedAt: number
}
/** `identity` names the journal's cut, not a reset a switch or room derived: a reading that comes
 *  and goes never clears an unconfirmed send. */
export type UsageLimitTrackedAttempt = UsageLimitContinueAttempt & { at: number }

async function deferUnchangedCut(
  deps: UsageLimitContinueDeps,
  cold: UsageLimitColdCuts,
  attempts: Map<string, UsageLimitTrackedAttempt>,
  id: string,
  cut: UsageLimitContinueSendCut,
  at: number
): Promise<boolean> {
  const current = activeUsageLimitCut(deps.host.store.getRecord(id), await cold.read(id))
  // Admission also refuses temporary backlog; yield the next passes without spending a failure.
  const key = attemptIdentity(cut)
  if (current && attemptIdentity(current) === key) {
    attempts.set(id, { identity: key, count: attempts.get(id)?.count ?? 0, at })
    return true
  }
  attempts.delete(id)
  return false
}

export async function sendUsageLimitContinue(args: {
  deps: UsageLimitContinueDeps
  holds: UsageLimitAccountHolds
  cold: UsageLimitColdCuts
  attempts: Map<string, UsageLimitTrackedAttempt>
  eligible: (id: string, cut: HostUsageLimitCut) => cut is UsageLimitContinueSendCut
  id: string
  cut: UsageLimitContinueSendCut
  switched?: boolean
  onAccepted?: () => void
  onTerminalFailure?: (reason: 'superseded' | 'failed') => Promise<void> | void
}): Promise<'superseded' | void> {
  const { deps, holds, cold, attempts, eligible, id, cut, onAccepted, onTerminalFailure } = args
  // Earlier sends take time; moved sources resolve again, once per new witness for every chat.
  if (!holds.bindingHolds(id, deps.host, holds.attributionBinding(id))) {
    await holds.attribute(id, deps.host, cut, deps.now())
  }
  // Still moving: yield without spending an attempt; a later pass resolves on settled sources.
  const binding = holds.attributionBinding(id)
  if (binding?.runtimeFence === undefined || !holds.bindingHolds(id, deps.host, binding)) {
    if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, deps.now()))) {
      await onTerminalFailure?.('superseded')
    }
    return 'superseded'
  }
  // The reading is live: one that arrived during earlier sends holds this one.
  const at = deps.now()
  const verdict = holds.verdict(id, cut, at)
  if (!holds.ready(id, cut, at, 0, verdict)) {
    deps.publish(id)
    return 'superseded'
  }
  const early = verdict.verifyCodexRefill
  if (early && !cold.canVerifyRefill(id)) {
    return 'superseded'
  }
  const { runtimeFence, launchFence } = binding
  const attempt: UsageLimitTrackedAttempt = {
    identity: attemptIdentity(cut),
    count: (attempts.get(id)?.count ?? 0) + 1,
    at
  }
  try {
    const mutation = await usageLimitContinueMutation({
      sessionId: id,
      cut: args.switched ? { ...cut, resetFromSwitch: true } : cut,
      at,
      expectedRuntimeFence: runtimeFence,
      early: !!early
    })
    let checked = cut
    const verify = async () => {
      if (
        early &&
        (!(await early()) ||
          !eligible(id, checked) ||
          !cold.canVerifyRefill(id) ||
          !holds.bindingHolds(id, deps.host, binding) ||
          holds.verdict(id, checked, deps.now()).verifyCodexRefill !== early)
      ) {
        throw new RestartContinuationSupersededError()
      }
    }
    const current = () =>
      usageLimitCutContinuable(deps.host, id, checked) &&
      verdict.dispatchRefill?.(deps.now()) === true
    const source = verdict.refillSource
    const codexRefill: CodexRefillCheck = (launch, model) =>
      !!source &&
      current() &&
      !!model &&
      model === deps.host.store.getRecord(id)?.options?.model &&
      launch?.route === 'managed' &&
      launch.accountId === source.accountId &&
      launch.refill?.binding === source.binding &&
      launch.refill.login === source.login &&
      currentCodexLogin(launch.codexHome, source.accountId) === source.login
    const result = await deps.send({
      ...mutation,
      expectedContinuationLaunch: { runtimeFence, launchFence },
      ...(early && { admitting: verify, restartAccount: Object.assign(current, { codexRefill }) }),
      beforeRun: async () => {
        const read = await cold.read(id)
        const current = read && holds.withSwitchReset(id, read)
        if (
          !current ||
          attemptIdentity(current) !== attemptIdentity(cut) ||
          !eligible(id, current) ||
          (await holds.moveBlocked(id, current)) ||
          !holds.bindingHolds(id, deps.host, binding) ||
          !holds.ready(id, current, deps.now())
        ) {
          throw new RestartContinuationSupersededError()
        }
        checked = current
      }
    })
    if (result.ok) {
      onAccepted?.()
      void deps.resumeStoppedGoal?.(id, mutation.envelope.clientOperationId)
      return
    }
    if (result.refusal.details?.reason === 'continuationSuperseded') {
      if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, at))) {
        await onTerminalFailure?.('superseded')
      }
      return 'superseded'
    }
    attempts.set(id, attempt)
    if (attempt.count >= 5) {
      await onTerminalFailure?.('failed')
    }
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      if (!(await deferUnchangedCut(deps, cold, attempts, id, cut, at))) {
        await onTerminalFailure?.('superseded')
      }
      return 'superseded'
    }
    // An exception cannot prove the message was refused before acceptance; never send it twice.
    const nextAttempt =
      error instanceof AgentSessionPreDispatchError ? attempt : { ...attempt, unconfirmed: true }
    attempts.set(id, nextAttempt)
    deps.host.logger.warn('automatic continue could not be confirmed', {
      scope: 'usage-limit-continue',
      sessionId: id,
      error
    })
    if (nextAttempt.unconfirmed || nextAttempt.count >= 5) {
      await onTerminalFailure?.('failed')
    }
  }
  deps.publish(id)
}

/** Sends the oldest due continues, a few per pass. A chat with no live agent takes one of the
 *  restart slots and keeps it until it has finished or held it too long. */
export async function sendDueUsageLimitContinues(args: {
  due: { id: string; cut: UsageLimitContinueSendCut; at: number; early?: () => boolean }[]
  deps: Pick<UsageLimitContinueDeps, 'agentBusy' | 'hasLiveAgent' | 'now'>
  restarts: Map<string, UsageLimitRestart>
  send: (id: string, cut: UsageLimitContinueSendCut) => Promise<'superseded' | void>
}): Promise<void> {
  const { due, deps, restarts, send } = args
  due.sort(
    (a, b) =>
      Number(!!a.early) - Number(!!b.early) || a.at - b.at || a.cut.resetsAt - b.cut.resetsAt
  )
  const now = deps.now()
  for (const [id, restart] of restarts) {
    const idleSince = deps.agentBusy?.(id) ? undefined : (restart.idleSince ?? now)
    if (
      now - restart.at >= USAGE_LIMIT_RESTART_HOLD_MS ||
      (idleSince !== undefined && now - idleSince >= USAGE_LIMIT_RESTART_IDLE_MS)
    ) {
      restarts.delete(id)
    } else {
      restart.idleSince = idleSince
    }
  }
  let sent = 0
  let supersededRefills = 0
  for (const next of due) {
    if (sent >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS) {
      break
    }
    if (next.early && (supersededRefills >= USAGE_LIMIT_CONTINUE_SENDS_PER_PASS || !next.early())) {
      continue
    }
    const reserve = deps.agentBusy && !deps.hasLiveAgent?.(next.id) && !restarts.has(next.id)
    if (reserve) {
      if (restarts.size >= USAGE_LIMIT_CONTINUE_MAX_RESTARTS) {
        continue
      }
      // Taken before the send: acceptance can precede delivery.
      restarts.set(next.id, { at: now })
    }
    if ((await send(next.id, next.cut)) === 'superseded') {
      if (next.early) {
        supersededRefills++
      }
      if (reserve) {
        restarts.delete(next.id)
      }
      continue
    }
    sent += 1
  }
}
