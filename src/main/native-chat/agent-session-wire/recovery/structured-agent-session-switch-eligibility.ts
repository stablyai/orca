import { recoveryModelWindow } from '../../../providers/accounts/recovery-model-window'
import { isDeepStrictEqual } from 'node:util'
import {
  sameAccountHome,
  usageLimitCutLaunch
} from './structured-agent-session-usage-limit-relaunch'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  usageLimitContinueIdentity,
  quotaSwitchEligible,
  ordinaryRetriesLeft,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { buildOnwardSwitchCut } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

export function eligibleAccountSwitchCut(
  deps: StructuredAgentSessionMutationContext['deps'],
  id: string,
  cut: HostUsageLimitCut,
  active: boolean,
  cancelling: (id: string, cut: HostUsageLimitCut) => boolean,
  afterByProvider?: ReadonlyMap<AutomaticSwitchProvider, number>
): AutomaticAccountSwitchCut | null {
  const { store, usageLimitAutoContinue: auto } = deps
  if (!auto?.automaticSwitchAdapters?.size || !active) {
    return null
  }
  const { turnEndedAt } = cut
  const record = store.getRecord(id)
  if (
    turnEndedAt === undefined ||
    cut.fence === undefined ||
    !record ||
    record.location.executionHostId !== store.hostId ||
    record.location.wslDistro !== null
  ) {
    return null
  }
  const adapter = auto.automaticSwitchAdapters.get(record.provider)
  if (!quotaSwitchEligible(cut, record.provider, adapter?.accountCount?.())) {
    return null
  }
  const floor = afterByProvider ? afterByProvider.get(record.provider) : adapter?.after()
  if (floor === undefined || !Number.isFinite(floor) || turnEndedAt <= floor) {
    return null
  }
  let entry: AutomaticAccountSwitchCut | undefined
  if (cut.signedOut) {
    entry = buildOnwardSwitchCut(
      id,
      record,
      { ...cut, turnEndedAt },
      automaticSwitchCutIdentity(id, cut),
      adapter
    )
  } else {
    const launch = usageLimitCutLaunch(record.launchedAccount, cut.fence, cut.launchAccount)
    if (launch.home) {
      const sourceProof =
        launch.route === 'managed' && launch.accountId
          ? ({ kind: 'managed', accountId: launch.accountId } as const)
          : launch.route === 'system'
            ? ({ kind: 'system' } as const)
            : launch.route === 'unknown'
              ? ({ kind: 'unknown' } as const)
              : ({ kind: 'legacy' } as const)
      entry = {
        id,
        record,
        cut: { ...cut, turnEndedAt },
        home: launch.home,
        sourceProof,
        ...(launch.accountId !== undefined && launch.route !== 'unknown'
          ? { launchedAccountId: launch.accountId }
          : {})
      }
    } else if (
      (record.provider === 'claude' || record.provider === 'codex') &&
      record.launchedAccount === undefined &&
      cut.launchAccount === undefined
    ) {
      // Genuinely absent legacy launch data with no later execution: route by founding folder only, never charge.
      entry = {
        id,
        record,
        cut: { ...cut, turnEndedAt },
        home: record.accountHome,
        sourceProof: { kind: 'legacy' }
      }
    }
  }
  if (
    !entry ||
    cancelling(id, cut) ||
    !isUsageLimitChatOpen(store, id) ||
    cancelsCut(record.usageLimitContinueCancel, cut) ||
    auto.isWorkspaceAsleep(record.location.workspaceId, record.location.executionHostId) ||
    auto.isSupersededRun?.(id, cut.turnEndedAt) === true
  ) {
    return null
  }
  return entry
}

/** The cuts a switch decided; those it deferred join `deferredKeys`, with no verdict yet. */
export function takeDeferredSwitchCuts(
  result: AutomaticAccountSwitchResult | undefined,
  candidates: readonly AutomaticAccountSwitchCut[],
  candidateKeys: readonly string[],
  deferredKeys: Set<string>
): readonly AutomaticAccountSwitchCut[] {
  const deferred = new Set(
    (result && 'reasons' in result ? (result.deferred ?? []) : []).map((c) =>
      automaticSwitchCutIdentity(c.id, c.cut)
    )
  )
  deferred.forEach((key) => deferredKeys.add(key))
  return candidates.filter((_, i) => !deferred.has(candidateKeys[i]))
}

export function createSwitchCutGuard(
  { store, usageLimitAutoContinue: auto }: StructuredAgentSessionMutationContext['deps'],
  verdicts: { active(): boolean; cancelling(id: string, cut: HostUsageLimitCut): boolean }
) {
  return (
    { id, record, cut }: AutomaticAccountSwitchCut,
    acquireCommit?: { id: string; signal?: AbortSignal }
  ) => {
    const live = record ? store.getRecord(id) : null
    return (
      record !== undefined &&
      verdicts.active() &&
      !verdicts.cancelling(id, cut) &&
      !acquireCommit?.signal?.aborted &&
      live !== null &&
      live.provider === record.provider &&
      live.location.executionHostId === record.location.executionHostId &&
      live.location.workspaceId === record.location.workspaceId &&
      live.location.wslDistro === record.location.wslDistro &&
      live.lease?.runtimeFence === record.lease?.runtimeFence &&
      live.launchedAccount?.fence === record.launchedAccount?.fence &&
      live.launchedAccount?.accountId === record.launchedAccount?.accountId &&
      (live.launchedAccount?.accountHome === record.launchedAccount?.accountHome ||
        (live.launchedAccount?.accountHome !== undefined &&
          record.launchedAccount?.accountHome !== undefined &&
          sameAccountHome(live.launchedAccount.accountHome, record.launchedAccount.accountHome))) &&
      sameAccountHome(live.accountHome, record.accountHome) &&
      live.launchDirectory === record.launchDirectory &&
      isDeepStrictEqual(live.providerHandleChain, record.providerHandleChain) &&
      live.options?.model === record.options?.model &&
      isUsageLimitChatOpen(store, id) &&
      !cancelsCut(live.usageLimitContinueCancel, cut) &&
      !auto?.isSupersededRun?.(
        id,
        cut.turnEndedAt,
        acquireCommit?.id === id ? 'refresh' : undefined
      ) &&
      !auto?.isWorkspaceAsleep(live.location.workspaceId, live.location.executionHostId)
    )
  }
}

export function switchDecision(
  adapter: AutomaticSwitchAdapter,
  candidates: AutomaticAccountSwitchCut[],
  candidateKeys: string[],
  now: number,
  currentAfter: number,
  usable?: (id: string, cut: HostUsageLimitCut) => boolean
) {
  const target = adapter.historyTarget?.()
  const canFollow = (c: AutomaticAccountSwitchCut) =>
    target !== undefined &&
    adapter.canFollow &&
    !c.cut.quota?.visited.some((v) => v.id === target) &&
    (c.cut.quota?.visited.length ?? 1) < (adapter.accountCount?.() ?? Infinity) &&
    (c.sourceProof?.kind === 'managed'
      ? c.sourceProof.accountId !== target
      : c.sourceProof?.kind === 'system' && target !== null) &&
    c.cut.turnEndedAt <= now
  const follows = (c: AutomaticAccountSwitchCut) => canFollow(c) && usable?.(c.id, c.cut)
  const initialFollow = new Set(candidates.filter(follows))
  const stamp = `${currentAfter}|${JSON.stringify(target)}|${adapter.stateKey(now)}|${candidates
    .map((c, i) =>
      c.onward
        ? `${candidateKeys[i]}:onward:${c.onward.accountId}`
        : `${candidateKeys[i]}:${JSON.stringify([c.sourceProof, c.cut.quota, recoveryModelWindow(c.record?.options?.model)])}:${initialFollow.has(c)}`
    )
    .join(',')}`
  const cuts = candidates.map((c) =>
    target && usable && canFollow(c) && !initialFollow.has(c) && ordinaryRetriesLeft(c.cut)
      ? { ...c, blockedFollowTarget: target }
      : c
  )
  return { target, follows, initialFollow, stamp, cuts }
}

export function createMutationWaiters(warn: (error: unknown) => void, active: () => boolean) {
  const waiting = new Map<AutomaticSwitchAdapter, Set<string>>()
  const defer = (
    adapter: AutomaticSwitchAdapter,
    candidates: AutomaticAccountSwitchCut[],
    onDeferredWake?: (ids: ReadonlySet<string>) => void,
    settled?: Promise<void>
  ) => {
    const queued = waiting.get(adapter)
    const ids = queued ?? new Set<string>()
    candidates.forEach((c) => ids.add(c.id))
    if (queued) {
      return
    }
    const flight = settled ?? adapter.pendingMutation?.()
    if (!flight) {
      return
    }
    waiting.set(adapter, ids)
    void flight
      .catch(warn)
      .then(() => {
        if (waiting.get(adapter) !== ids) {
          return
        }
        waiting.delete(adapter)
        if (active()) {
          onDeferredWake?.(ids)
        }
      })
      .catch(warn)
  }

  return { defer, clear: () => waiting.clear() }
}

export const sameQuotaLineage = (a: HostUsageLimitCut, b: HostUsageLimitCut) =>
  a.chain === b.chain &&
  isDeepStrictEqual(a.quota, b.quota) &&
  isDeepStrictEqual(a.launchAccount, b.launchAccount)
export function matchesSwitchCut(
  read: HostUsageLimitCut,
  trigger: AutomaticAccountSwitchCut,
  adapter: AutomaticSwitchAdapter
) {
  return (
    (trigger.onward ? read.signedOut?.at === trigger.onward.signedOutAt : !read.signedOut) &&
    quotaSwitchEligible(read, adapter.provider, adapter.accountCount?.()) &&
    sameQuotaLineage(read, trigger.cut) &&
    read.turnEndedAt === trigger.cut.turnEndedAt &&
    usageLimitContinueIdentity(read) === usageLimitContinueIdentity(trigger.cut)
  )
}

export function exhaustedCuts(result: AutomaticAccountSwitchResult | undefined) {
  const reasons = result && ('reasons' in result ? result.reasons : result.skippedReasons)
  const keys = new Set<string>()
  for (const { cut, reason } of reasons ?? []) {
    if (reason === 'all-cooling-down') {
      keys.add(automaticSwitchCutIdentity(cut.id, cut.cut))
    }
  }
  return (entry: AutomaticAccountSwitchCut) =>
    keys.has(automaticSwitchCutIdentity(entry.id, entry.cut))
}
