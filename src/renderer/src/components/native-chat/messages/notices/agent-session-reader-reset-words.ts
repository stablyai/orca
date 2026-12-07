// A reset time in this reader's clock and app language, worded when the row renders.
import { i18n } from '@/i18n/i18n'
import { formatUsageLimitResetClock } from '../../../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentSessionUsageLimitResetWords } from '../../../../../../shared/agent-session/failures/agent-session-usage-limit-words'

export const readerUsageLimitResetWords: AgentSessionUsageLimitResetWords = (resetsAt) =>
  formatUsageLimitResetClock(resetsAt, Date.now(), i18n.language)

const SIGN_IN_CHANGE_KINDS: ReadonlySet<string> = new Set([
  'selectionUnavailableAfterSignInChange',
  'signInChangedModel',
  'signInChangedModelUnconfirmed'
])

/** A sign-in change row its fact fully describes, so it is worded from the fact for this reader. */
export const signInChangeKind = (kind: string): boolean => SIGN_IN_CHANGE_KINDS.has(kind)
