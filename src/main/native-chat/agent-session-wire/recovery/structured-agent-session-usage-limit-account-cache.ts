import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { switchFreeIdentity } from './structured-agent-session-usage-limit-chain'
import type { SwitchReset } from './structured-agent-session-usage-limit-chain'
import { withMovedCutReset } from './structured-agent-session-usage-limit-account-schedule'
import type {
  UsageLimitAccountLabel,
  UsageLimitAccountScope
} from './structured-agent-session-usage-limit-account-types'
import {
  sameAccountHome,
  type UsageLimitRelaunchedCuts
} from './structured-agent-session-usage-limit-relaunch'
import type { UsageLimitSavedAccountMove } from './structured-agent-session-usage-limit-saved-accounts'

export type UsageLimitAccountMove = {
  cut: string
  to: AgentSessionAccountHome
  at: number
} & Partial<UsageLimitSavedAccountMove> &
  /** The account moved to, when it is out of quota too; its label is '' when it has none. */
  Partial<UsageLimitAccountLabel>

/** Keep the first observed move time while the cut, target and target quota stay the same. */
export function noteAccountMove(
  moves: Map<string, UsageLimitAccountMove>,
  id: string,
  move: UsageLimitAccountMove | null,
  label: () => UsageLimitAccountLabel | undefined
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
    moves.set(id, { ...move, ...label() })
  }
}

export function accountSwitchReset<T extends NativeChatUsageLimitCut & { switchOnly?: true }>(
  id: string,
  cut: T,
  moved: ReadonlyMap<string, UsageLimitAccountMove>,
  relaunched: UsageLimitRelaunchedCuts
): T & SwitchReset {
  const at = cut.switchOnly ? undefined : relaunched.at(id, switchFreeIdentity(cut))
  return withMovedCutReset(
    moved.get(id) ?? (at ? { cut: switchFreeIdentity(cut), at } : undefined),
    cut
  )
}

export function accountSwitchRoom(
  id: string,
  cut: NativeChatUsageLimitCut & SwitchReset,
  providers: ReadonlyMap<string, string>,
  scopes: ReadonlyMap<string, UsageLimitAccountScope | undefined>,
  relaunched: UsageLimitRelaunchedCuts,
  now: number
): void {
  relaunched.askForRoom({
    id,
    cut,
    provider: providers.get(id),
    scope: scopes.get(id),
    now
  })
}

export function cutRefForMovedCheck<
  T extends { turnItemId: string; resetsAt?: number; signedOut?: { at: number } } & SwitchReset
>(cut: T): { turnItemId: string; resetsAt?: number; signedOut?: { at: number } } {
  return cut.resetFromSwitch
    ? { turnItemId: cut.turnItemId, ...(cut.signedOut ? { signedOut: cut.signedOut } : {}) }
    : cut
}

export function unheldAccountVerdict(
  resetsAt: number,
  awaitingRoom: boolean,
  outOfQuota: Partial<Pick<UsageLimitAccountLabel, 'label' | 'method'>> & {
    limitedAccount?: string
    limitedAccountMethod?: UsageLimitAccountLabel['method']
  }
) {
  return {
    resetsAt,
    unknownReset: false,
    awaitingReading: false,
    awaitingRoom,
    releasedByRoom: false,
    ...outOfQuota
  }
}
