// Whether a chat's usage-limit cut still holds where the chat would run now: its last attribution
// found it on the account the cut hit, and nothing that attribution was computed under has moved.
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { switchFreeIdentity } from './structured-agent-session-usage-limit-chain'
import {
  sameAccountHome,
  usageLimitAttributionBindingHolds,
  type UsageLimitAttributionBinding
} from './structured-agent-session-usage-limit-relaunch'

type BindingHost = Parameters<typeof usageLimitAttributionBindingHolds>[1]
export type HitCut = { turnItemId: string; resetsAt: number }

/** Proved still on the account it hit: not moved or relaunched since, and either a launch names
 *  that account and the saved account selected now is the one the cut ran on (none for none), or,
 *  with no launch naming it, the chat still launches under its own home with no saved account
 *  selected, so it has nowhere it could have moved to. */
export function cutOnHitAccount(input: {
  hit: { home: AgentSessionAccountHome | null; relaunched: boolean; accountId?: string }
  movedTo: AgentSessionAccountHome | null
  /** The home a launch would use now; absent where it isn't resolved here (WSL). */
  home?: AgentSessionAccountHome
  ownHome: AgentSessionAccountHome
  selectedAccountId: string | undefined
}): boolean {
  const { hit, movedTo, home } = input
  if (movedTo || hit.relaunched) {
    return false
  }
  return hit.home !== null
    ? hit.accountId === input.selectedAccountId
    : home !== undefined &&
        sameAccountHome(home, input.ownHome) &&
        input.selectedAccountId === undefined
}

/** Each chat's cut as its last attribution proved it still on the account it hit. */
export class UsageLimitHitAccounts {
  private readonly cuts = new Map<string, { cut: string; binding: UsageLimitAttributionBinding }>()

  /** `cut` is the cut's switch-free identity when proved on its account under `binding`, else null. */
  note(id: string, cut: string | null, binding: UsageLimitAttributionBinding): void {
    if (cut === null) {
      this.cuts.delete(id)
    } else {
      this.cuts.set(id, { cut, binding })
    }
  }

  /** The cut is the one proved, and nothing its attribution was computed under has moved since. */
  holds(id: string, cut: HitCut, host: BindingHost): boolean {
    const proved = this.cuts.get(id)
    return (
      proved?.cut === switchFreeIdentity(cut) &&
      usageLimitAttributionBindingHolds(id, host, proved.binding)
    )
  }

  forget(id: string): void {
    this.cuts.delete(id)
  }

  retain(shown: ReadonlySet<string>): void {
    for (const id of this.cuts.keys()) {
      if (!shown.has(id)) {
        this.cuts.delete(id)
      }
    }
  }

  clear(): void {
    this.cuts.clear()
  }
}
