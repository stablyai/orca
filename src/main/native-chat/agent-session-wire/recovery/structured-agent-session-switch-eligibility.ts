import type { AutomaticAccountSwitchReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { agentSessionLeaseIsReleased } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleRoot } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readAgyConversationBackend } from '../../../antigravity/sessions/agy-conversation-backend'
import { agyQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  isEligibleSwitchChain,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { usageLimitBlockStartedAt } from './structured-agent-session-usage-limit-account-verdict'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { buildOnwardSwitchCut } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'

// Selection changes the account only. The next launch reads the latest resume point from the store.
function sameSwitchConversation(record: AgentSessionRecord, live: AgentSessionRecord) {
  const before = record.providerHandleChain.at(-1)?.handle
  const after = live.providerHandleChain.at(-1)?.handle
  if (!before || !after) {
    return before === after
  }
  if (agentSessionProviderHandleRoot(before) !== agentSessionProviderHandleRoot(after)) {
    return false
  }
  if (record.provider !== 'antigravity' || before.resumeCursor === after.resumeCursor) {
    return true
  }
  // This adapter also derives account eligibility and cooldown scope from its cursor.
  const source = readAgyConversationBackend(before.resumeCursor)
  const current = readAgyConversationBackend(after.resumeCursor)
  return (
    source?.auth === 'agy-login' &&
    current?.auth === 'agy-login' &&
    agyQuotaGroup(source.model) === agyQuotaGroup(current.model)
  )
}

export function switchRuntimeCurrent(
  record: AgentSessionRecord,
  live: AgentSessionRecord,
  attributionCurrent: () => boolean
): boolean | 'defer' {
  if (!sameSwitchConversation(record, live)) {
    return false
  }
  if (live.lease?.runtimeFence === record.lease?.runtimeFence) {
    return true
  }
  // Retiring the old agent after a peer moved invalidates attribution, not the pending verdict.
  return agentSessionLeaseIsReleased(live.lease) &&
    live.lease.deathEvidence?.ownerFence === record.lease.runtimeFence &&
    !attributionCurrent()
    ? 'defer'
    : false
}

export function eligibleAccountSwitchCut(
  deps: StructuredAgentSessionMutationContext['deps'],
  id: string,
  cut: HostUsageLimitCut,
  active: boolean,
  cancelling: (id: string, cut: HostUsageLimitCut) => boolean,
  afterByProvider?: ReadonlyMap<AutomaticSwitchProvider, number>,
  skip: (reason: AutomaticAccountSwitchReason) => void = () => {}
): AutomaticAccountSwitchCut | null {
  const { store, usageLimitAutoContinue: auto } = deps
  if (!auto?.automaticSwitchAdapters?.size || !active) {
    return null
  }
  const { turnEndedAt } = cut
  const record = store.getRecord(id)
  if (
    !record ||
    cancelling(id, cut) ||
    !isUsageLimitChatOpen(store, id) ||
    cancelsCut(record.usageLimitContinueCancel, cut) ||
    auto.isSupersededRun?.(id, cut.turnEndedAt) === true
  ) {
    return null
  }
  if (
    !isEligibleSwitchChain(cut.chain) ||
    turnEndedAt === undefined ||
    cut.fence === undefined ||
    (record.provider === 'antigravity' && cut.chain !== 0) ||
    record.location.executionHostId !== store.hostId ||
    record.location.wslDistro !== null
  ) {
    skip(cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ? 'chain_limit' : 'not_eligible')
    return null
  }
  const adapter = auto.automaticSwitchAdapters.get(record.provider)
  const floor = afterByProvider ? afterByProvider.get(record.provider) : adapter?.after()
  const blockStartedAt = usageLimitBlockStartedAt(cut, record.provider) ?? turnEndedAt
  if (floor === undefined || !Number.isFinite(floor) || blockStartedAt <= floor) {
    if (floor !== undefined) {
      skip('person_or_newer_work')
    }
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
    auto.isWorkspaceAsleep(
      record.location.workspaceId,
      record.location.executionHostId,
      record.sleptAt === undefined
    )
  ) {
    skip(entry || cut.signedOut ? 'not_eligible' : 'source_unknown')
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
