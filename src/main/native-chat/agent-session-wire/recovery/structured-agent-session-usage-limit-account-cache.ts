import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { switchFreeIdentity } from './structured-agent-session-usage-limit-chain'
import type { SwitchReset } from './structured-agent-session-usage-limit-chain'
import {
  isAccountHoldSchedulable,
  withMovedCutReset
} from './structured-agent-session-usage-limit-account-schedule'
import type {
  UsageLimitAccountScope,
  UsageLimitAccountVerdict
} from './structured-agent-session-usage-limit-account-types'
import {
  sameAccountHome,
  type UsageLimitRelaunchedCuts
} from './structured-agent-session-usage-limit-relaunch'
import type { UsageLimitSavedAccountMove } from './structured-agent-session-usage-limit-saved-accounts'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

export const UNKNOWN_RESET_ASK_MS = 10 * 60_000

export function unattributedCodexQuotaScope(
  record: AgentSessionRecord | null
): UsageLimitAccountScope | undefined {
  return record?.provider === 'codex' &&
    record.location.wslDistro === null &&
    record.accountOverride
    ? { scope: JSON.stringify(record.accountOverride), requireFreshReading: true }
    : undefined
}

export type UsageLimitAccountMove = {
  cut: string
  to: AgentSessionAccountHome
  at: number
  /** The name of the account moved to, when it is out of quota too; '' when it has none. */
  label?: string
} & Partial<UsageLimitSavedAccountMove>

/** Keep the first observed move time while the cut, target and target quota stay the same. */
export function noteAccountMove(
  moves: Map<string, UsageLimitAccountMove>,
  id: string,
  move: UsageLimitAccountMove | null,
  label: () => string | undefined
): void {
  if (!move) {
    moves.delete(id)
    return
  }
  const prior = moves.get(id)
  if (
    prior?.cut !== move.cut ||
    !sameAccountHome(prior.to, move.to) ||
    prior.account !== move.account ||
    prior.limitedUntil !== move.limitedUntil
  ) {
    const name = label()
    moves.set(id, { ...move, ...(name !== undefined ? { label: name } : {}) })
  }
}

export function accountSwitchReset<T extends NativeChatUsageLimitCut>(
  id: string,
  cut: T,
  moved: ReadonlyMap<string, UsageLimitAccountMove>,
  relaunched: UsageLimitRelaunchedCuts
): T & SwitchReset {
  const at = relaunched.at(id, switchFreeIdentity(cut))
  return withMovedCutReset(
    moved.get(id) ?? (at ? { cut: switchFreeIdentity(cut), at } : undefined),
    cut
  )
}

export function createAccountQuotaRequest(
  providers: ReadonlyMap<string, string>,
  scopes: ReadonlyMap<string, UsageLimitAccountScope | undefined>,
  relaunched: UsageLimitRelaunchedCuts,
  verdict: (
    id: string,
    cut: NativeChatUsageLimitCut & { resetsAt: number } & SwitchReset,
    now: number
  ) => UsageLimitAccountVerdict
): (
  id: string,
  cut: NativeChatUsageLimitCut & SwitchReset,
  now: number,
  automatic: boolean
) => void {
  return (id, cut, now, automatic) => {
    const scope = scopes.get(id)
    if (scope?.requireFreshReading) {
      const reset = cut.resetsAt ?? cut.turnEndedAt
      if (reset !== undefined) {
        const limited = { ...cut, resetsAt: reset }
        const hold = verdict(id, limited, now)
        if (
          isAccountHoldSchedulable(limited, now, () => hold) &&
          (hold.unknownReset ||
            hold.awaitingRoom ||
            (hold.awaitingReading && now >= hold.resetsAt + 15_000))
        ) {
          scope.account?.refresh(
            hold.unknownReset ? UNKNOWN_RESET_ASK_MS : undefined,
            hold.unknownReset ? (cut.turnEndedAt ?? reset) : hold.resetsAt
          )
        }
      }
      return
    }
    if (!automatic) {
      return
    }
    relaunched.askForRoom({
      id,
      cut,
      provider: providers.get(id),
      scope,
      now
    })
  }
}
