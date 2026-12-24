import {
  shownUsageLimitSwitchReason,
  usageLimitSwitchReasonSentence
} from '../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-switch-reason'
import type { AutomaticSwitchStop } from './automatic-switch-adapter'

/** Why a terminal stayed on its account, as one sentence for its coordinator. A wait, a person's
 *  own action and newer work say nothing. */
export function automaticSwitchStaySentence(
  account: string | null | undefined,
  stopped: AutomaticSwitchStop | undefined,
  failed: boolean
): string | undefined {
  const reason = failed
    ? 'failed'
    : stopped === 'waiting' || stopped === 'person_or_newer_work'
      ? undefined
      : account?.startsWith('auth:')
        ? 'external-login'
        : shownUsageLimitSwitchReason(typeof stopped === 'string' ? stopped : undefined)
  return reason && usageLimitSwitchReasonSentence(reason)
}
