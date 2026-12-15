import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import {
  cancelsCut,
  isUsageLimitChatOpen
} from './structured-agent-session-usage-limit-disposition'
import { usageLimitCutLaunch } from './structured-agent-session-usage-limit-relaunch'
import {
  logAccountSwitchBlocked,
  type AccountSwitchBlock
} from './structured-agent-session-switch-block-log'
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
  const blocked = (check: AccountSwitchBlock) => logAccountSwitchBlocked(id, cut, check)
  const { turnEndedAt } = cut
  const record = store.getRecord(id)
  if (cut.chain !== 0) {
    return blocked('chained-continue')
  }
  if (turnEndedAt === undefined || cut.fence === undefined) {
    return blocked('no-turn-fence')
  }
  if (!record) {
    return blocked('no-record')
  }
  if (record.location.executionHostId !== store.hostId || record.location.wslDistro !== null) {
    return blocked('other-host-or-wsl')
  }
  const adapter = auto.automaticSwitchAdapters.get(record.provider)
  const floor = afterByProvider ? afterByProvider.get(record.provider) : adapter?.after()
  if (floor === undefined || !Number.isFinite(floor)) {
    return null
  }
  if (turnEndedAt <= floor) {
    return blocked('before-switch-floor')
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
  if (!entry) {
    return blocked('no-launched-account')
  }
  if (deps.ephemeralSession?.(id) === true) {
    return blocked('ephemeral')
  }
  if (cancelling(id, cut) || cancelsCut(record.usageLimitContinueCancel, cut)) {
    return blocked('cancelled')
  }
  if (!isUsageLimitChatOpen(store, id)) {
    return blocked('chat-closed')
  }
  if (auto.isWorkspaceAsleep(record.location.workspaceId, record.location.executionHostId)) {
    return blocked('workspace-asleep')
  }
  if (auto.isSupersededRun?.(id, cut.turnEndedAt) === true) {
    return blocked('superseded-run')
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
