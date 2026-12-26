import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { HostUsageLimitCut, SwitchReset } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountScope } from './structured-agent-session-usage-limit-account-types'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { UsageLimitDueEntry } from './structured-agent-session-usage-limit-send'
import {
  sameAccountHome,
  type usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'
import {
  currentCodexLogin,
  type CodexRefillCheck
} from '../../../codex/structured/launch/codex-refill-login'
import {
  releaseRefusedTrial,
  canBatchAllowance,
  canTryAllowance,
  currentAllowance,
  reserveAllowance
} from '../../../rate-limits/providers/codex/codex-allowance'
import { RestartContinuationSupersededError } from './structured-agent-session-restart-continuation'

export function codexRefillScope(
  scope: UsageLimitAccountScope | undefined,
  current: () => AgentSessionRecord | null | undefined,
  hit: ReturnType<typeof usageLimitCutLaunch>,
  cut: Omit<HostUsageLimitCut, 'chain'>
): UsageLimitAccountScope | undefined {
  if (!scope?.codexRefill) {
    return scope
  }
  const source = scope.codexRefill
  const home = hit.home
  if (
    hit.route !== 'managed' ||
    !home ||
    hit.accountId !== source.accountId ||
    cut.signedOut ||
    cut.switchOnly ||
    !cut.turnEndedAt ||
    !cut.blockers?.length ||
    !cut.blockers.every(
      (b) =>
        b.provider === 'codex' &&
        b.scope === 'window' &&
        (b.minutes === 300 || b.minutes === 10080) &&
        b.reported?.binding === source.binding &&
        !b.reported.inexact
    ) ||
    !(source.lastAuthenticatedAt < cut.turnEndedAt)
  ) {
    return { ...scope, codexRefill: undefined }
  }
  const enabled = () => {
    const record = current()
    const launch = record?.launchedAccount
    return (
      source.enabled() &&
      record?.provider === 'codex' &&
      record.location.wslDistro === null &&
      !!record.options?.model &&
      cut.blockers?.every(
        (b) =>
          b.provider === 'codex' &&
          b.scope === 'window' &&
          b.reported?.model === record.options?.model
      ) === true &&
      (!launch ||
        (launch.route === 'managed' &&
          launch.accountId === source.accountId &&
          sameAccountHome(home, launch.accountHome)))
    )
  }
  return { ...scope, codexRefill: { ...source, enabled } }
}

// Keep the existing system-home relaunch rule separate from managed Codex recovery.
export function unmanagedRelaunch(
  scope: UsageLimitAccountScope | undefined,
  cut: NativeChatUsageLimitCut
) {
  return scope?.unmanagedCodex === true && !cut.blockers?.some((b) => 'reported' in b && b.reported)
}

export function allowanceFor(
  scope: UsageLimitAccountScope | undefined,
  cut: NativeChatUsageLimitCut & Pick<HostUsageLimitCut, 'refillRetry'>,
  now: number
) {
  const source = scope?.codexRefill
  const ended = cut.turnEndedAt
  const retry = cut.refillRetry
  if (
    !source ||
    !ended ||
    !source.enabled() ||
    !cut.blockers?.length ||
    (retry && (retry.count >= 5 || now < retry.at + 60_000 * 2 ** (retry.count - 1)))
  ) {
    return
  }
  const minutes = cut.blockers.map((b) => ('minutes' in b ? b.minutes : 0))
  const after = Math.max(ended, retry?.at ?? 0)
  const proofAt = (time: number) =>
    currentAllowance(scope.account?.read(), source.login, source.accountId, after, minutes, time)
  const proof = proofAt(now)
  if (!proof) {
    return
  }
  return {
    login: source.login,
    at: proof.startedAt,
    available: () => canTryAllowance(source.login),
    guard(messageId: string, stillEligible: () => boolean, clock: () => number) {
      let release: (() => void) | undefined
      const current = () =>
        stillEligible() &&
        source.enabled() &&
        proofAt(clock()) === proof &&
        canTryAllowance(source.login, messageId)
      const codexRefill: CodexRefillCheck = (launch, model) =>
        current() &&
        launch?.route === 'managed' &&
        launch.accountId === source.accountId &&
        launch.refill?.binding === source.binding &&
        launch.refill.login === source.login &&
        !!model &&
        !!cut.blockers?.every(
          (b) => b.provider === 'codex' && b.scope === 'window' && b.reported?.model === model
        ) &&
        currentCodexLogin(launch.codexHome, source.accountId) === source.login
      const releaseRefill = () => release?.()
      return {
        release: releaseRefill,
        restartAccount: Object.assign(current, { codexRefill, releaseRefill }),
        admitting: () => {
          if (!current() || currentCodexLogin(source.home, source.accountId) !== source.login) {
            throw new RestartContinuationSupersededError()
          }
          release ??= reserveAllowance(source.login, messageId)
        }
      }
    }
  }
}

export async function pendingRefill(session: StructuredAgentSessionHostSession | undefined) {
  const pin = session?.restartSelection
  if (!session || !pin || 'targetAccount' in pin || !pin.current.codexRefill) {
    return
  }
  const row = await session.journal.reads.submission(pin.messageId)
  const tag = row?.usageLimitContinuation
  return row?.origin === 'host' &&
    row.dispatchState === 'pending' &&
    row.handoverRecorded &&
    !row.answeredInTurn &&
    tag?.resetFromSwitch === false
    ? tag
    : undefined
}

export function withAllowance<T extends NativeChatUsageLimitCut>(
  scope: UsageLimitAccountScope | undefined,
  cut: T & SwitchReset
): T & SwitchReset {
  if (cut.resetsAt !== undefined || !scope?.codexRefill) {
    return cut
  }
  const at = scope.account?.read()?.updatedAt
  const proof = at && allowanceFor(scope, cut, at)
  // This is only the earliest send instant. The cut and its durable tag have no reset.
  return proof ? { ...cut, resetsAt: proof.at, allowanceOnly: true } : cut
}
export function requestAllowance(
  scope: UsageLimitAccountScope | undefined,
  cut: HostUsageLimitCut & SwitchReset,
  now: number
) {
  const source = scope?.codexRefill
  if (source && cut.refillRetry) {
    releaseRefusedTrial(source.login, cut.refillRetry.messageId)
  }
  if (
    source?.enabled() &&
    (cut.allowanceOnly || (cut.resetsAt ?? Infinity) > now) &&
    (cut.refillRetry?.count ?? 0) < 5
  ) {
    source.refresh(now)
  }
}

export function firstPerPool(due: UsageLimitDueEntry[]) {
  const first = new Map<string, UsageLimitDueEntry>()
  for (const entry of due) {
    if (entry.kind !== 'continue' || !entry.allowance) {
      continue
    }
    const previous = first.get(entry.allowance)
    if (
      !previous ||
      previous.kind !== 'continue' ||
      previous.cut.turnEndedAt > entry.cut.turnEndedAt
    ) {
      first.set(entry.allowance, entry)
    }
  }
  return due.filter(
    (entry) =>
      entry.kind !== 'continue' ||
      !entry.allowance ||
      first.get(entry.allowance) === entry ||
      canBatchAllowance(entry.allowance)
  )
}
