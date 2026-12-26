import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../shared/settings/account-fallback-cooldowns'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'

export function accountRefusal(id: string | null | undefined, resetsAt?: number, endedAt?: number) {
  const until = resetsAt ?? (endedAt && endedAt + DEFAULT_ACCOUNT_COOLDOWN_MS)
  return id !== undefined && until ? [{ id, until }] : []
}

export type Refusals = HostUsageLimitCut['refused']
export function refusalUntil(
  refused: Refusals,
  account: string | null | undefined,
  now: number,
  covered = false
) {
  return refused?.find(
    ({ id, until }) => until > now && (id === account || (covered && id === null))
  )?.until
}
