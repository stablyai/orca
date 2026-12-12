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
import { isPinnedClaudeChat } from '../../../claude-accounts/profiles/routing/claude-account-pins'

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
    record.location.wslDistro !== null ||
    // A chat pinned to a bot's own account never moves the host's selection: it stays on its pin.
    isPinnedClaudeChat(record)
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
