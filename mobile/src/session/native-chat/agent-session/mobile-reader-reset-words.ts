// A reset time a failure's fact names, in this phone's clock and the app's language, worded on render.
import type { AgentSessionUsageLimitResetWords } from '../../../../../src/shared/agent-session/failures/agent-session-usage-limit-words'
import { mobileUsageLimitClock } from '../../../bots/mobile-usage-limit-copy'
import { getUiIntlLocale } from '../../../i18n/ui-intl-locale'

export const mobileReaderResetWords: AgentSessionUsageLimitResetWords = (resetsAt) =>
  mobileUsageLimitClock(resetsAt, Date.now(), getUiIntlLocale())

const SIGN_IN_CHANGE_KINDS: ReadonlySet<string> = new Set([
  'selectionUnavailableAfterSignInChange',
  'signInChangedModel',
  'signInChangedModelUnconfirmed'
])

/** A sign-in change row its fact fully describes, so it is worded from the fact for this reader. */
export const mobileSignInChangeKind = (kind: string): boolean => SIGN_IN_CHANGE_KINDS.has(kind)
