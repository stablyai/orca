import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import { buildOnwardSwitchCut } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type {
  AutomaticAccountSwitchCut,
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
    cut.chain !== 0 ||
    turnEndedAt === undefined ||
    cut.fence === undefined ||
    !record ||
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
    const { home, accountId } = usageLimitCutLaunch(record.launchedAccount, cut.fence)
    if (home) {
      entry = {
        id,
        record,
        cut: { ...cut, turnEndedAt },
        home,
        ...(accountId !== undefined ? { launchedAccountId: accountId } : {})
      }
    }
  }
  if (
    !entry ||
    cancelling(id, cut) ||
    !isUsageLimitChatOpen(store, id) ||
    cancelsCut(record.usageLimitContinueCancel, cut) ||
    auto.isWorkspaceAsleep(record.location.workspaceId, record.location.executionHostId)
  ) {
    return null
  }
  return entry
}

/** An undecided hold is `quiet` once its switch committed, or with no other saved account to
 *  move to; either way there is no switch to announce. */
export function undecidedSwitchHold(
  deps: StructuredAgentSessionMutationContext['deps'],
  id: string,
  entry?: { switched?: boolean }
): 'pending' | 'quiet' {
  const provider = deps.store.getRecord(id)?.provider
  const adapter = provider
    ? deps.usageLimitAutoContinue?.automaticSwitchAdapters?.get(provider)
    : undefined
  return entry?.switched || adapter?.hasOtherAccount?.() === false ? 'quiet' : 'pending'
}
