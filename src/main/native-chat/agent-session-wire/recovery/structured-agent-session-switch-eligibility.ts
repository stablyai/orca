import { isDeepStrictEqual } from 'node:util'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  isEligibleSwitchChain,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { buildOnwardSwitchCut } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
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
    !isEligibleSwitchChain(cut.chain) ||
    turnEndedAt === undefined ||
    cut.fence === undefined ||
    !record ||
    (record.provider === 'antigravity' && cut.chain !== 0) ||
    record.location.executionHostId !== store.hostId ||
    record.location.wslDistro !== null
  ) {
    return null
  }
  const adapter = auto.automaticSwitchAdapters.get(record.provider)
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
    const launch = usageLimitCutLaunch(record, cut.fence, cut.launchAccount)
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
    deps.ephemeralSession?.(id) === true ||
    cancelling(id, cut) ||
    !isUsageLimitChatOpen(store, id) ||
    cancelsCut(record.usageLimitContinueCancel, cut) ||
    auto.isWorkspaceAsleep(
      record.location.workspaceId,
      record.location.executionHostId,
      record.sleptAt === undefined
    ) ||
    auto.isSupersededRun?.(id, cut.turnEndedAt) === true
  ) {
    return null
  }
  return entry
}

/** Per-step verdict key: separates onward failures on the same root turn from earlier committed hops. */
export const switchVerdictCutKey = (
  id: string,
  cut: { turnItemId: string; resetsAt?: number; signedOut?: { at: number } }
): string =>
  cut.signedOut
    ? `${automaticSwitchCutIdentity(id, cut)}:onward:${cut.signedOut.at}`
    : automaticSwitchCutIdentity(id, cut)

/** The cuts a switch decided; those it deferred join `deferredKeys`, with no verdict yet. */
export function takeDeferredSwitchCuts(
  result: AutomaticAccountSwitchResult | undefined,
  candidates: readonly AutomaticAccountSwitchCut[],
  candidateKeys: readonly string[],
  deferredKeys: Set<string>
): readonly AutomaticAccountSwitchCut[] {
  const deferred = new Set(
    (result && 'reasons' in result ? (result.deferred ?? []) : []).map((c) =>
      switchVerdictCutKey(c.id, c.cut)
    )
  )
  deferred.forEach((key) => deferredKeys.add(key))
  return candidates.filter((_, i) => !deferred.has(candidateKeys[i]))
}

export function deferStaleBatch(
  batch: readonly AutomaticAccountSwitchCut[],
  store: StructuredAgentSessionMutationContext['deps']['store'],
  retrying: ReadonlySet<string>,
  retry: Set<string>,
  deferredKeys: Set<string>
): boolean {
  const stale = batch.some(({ id, record }) => {
    const live = record && store.getRecord(id)
    return live && !isDeepStrictEqual(live.providerHandleChain, record.providerHandleChain)
  })
  if (!stale) {
    return false
  }
  // A resume save can invalidate the entire selection. Allow one fresh attempt per cut.
  for (const { id, cut } of batch) {
    const key = switchVerdictCutKey(id, cut)
    if (!retrying.has(key)) {
      retry.add(key)
      deferredKeys.add(key)
    }
  }
  return true
}
