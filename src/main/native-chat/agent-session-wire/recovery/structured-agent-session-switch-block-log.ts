import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import {
  usageLimitContinueIdentity,
  type HostUsageLimitCut
} from './structured-agent-session-usage-limit-chain'

/** The eligibility check that kept a usage-limited chat out of an automatic account switch. */
export type AccountSwitchBlock =
  | 'chained-continue'
  | 'no-turn-fence'
  | 'no-record'
  | 'other-host-or-wsl'
  | 'before-switch-floor'
  | 'no-launched-account'
  | 'ephemeral'
  | 'cancelled'
  | 'chat-closed'
  | 'workspace-asleep'
  | 'superseded-run'

const MAX_LOGGED_CHATS = 256
/** The last cut and check logged per chat, so a repeated pass logs it once. */
const logged = new Map<string, string>()

/** Logs which check skipped this chat's cut, once per cut and check, while its limit still holds.
 *  Returns null so a caller can return it. */
export function logAccountSwitchBlocked(
  id: string,
  cut: HostUsageLimitCut,
  check: AccountSwitchBlock,
  now = Date.now()
): null {
  const holds =
    cutCooldownResetAt({ resetsAt: cut.resetsAt, turnEndedAt: cut.turnEndedAt ?? now }, now) > now
  const key = `${usageLimitContinueIdentity(cut)}|${check}`
  if (!holds || logged.get(id) === key) {
    return null
  }
  logged.delete(id)
  logged.set(id, key)
  if (logged.size > MAX_LOGGED_CHATS) {
    const oldest = logged.keys().next()
    if (!oldest.done) {
      logged.delete(oldest.value)
    }
  }
  console.warn(
    '[accounts] Automatic account switch skipped a usage-limited chat:',
    JSON.stringify({ sessionId: id, check, chain: cut.chain })
  )
  return null
}
