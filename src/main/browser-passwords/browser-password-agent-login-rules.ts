/** Pure rules for an agent login: which saved login fits, and what each page answer means. */
import type {
  BrowserPasswordAgentFillOutcome,
  BrowserPasswordAgentLoginEntry,
  BrowserPasswordAgentLoginResult
} from '../../shared/browser/passwords/browser-password-agent-login'
import type { BrowserPasswordEntrySummary } from '../../shared/browser/passwords/browser-passwords-types'
import type { BrowserPasswordLoginOutcome } from './browser-password-login-tracker'

export function toBrowserPasswordAgentLoginEntry(
  entry: BrowserPasswordEntrySummary
): BrowserPasswordAgentLoginEntry {
  return {
    id: entry.id,
    origin: entry.origin,
    username: entry.username,
    lastUsedAt: entry.lastUsedAt
  }
}

/**
 * Only logins saved for exactly this origin. The vault also matches sibling subdomains for the
 * person's picker; an agent never gets those, since nobody looked at which site it is.
 */
export function exactOriginBrowserPasswordEntries(
  origin: string,
  entries: readonly BrowserPasswordEntrySummary[]
): BrowserPasswordEntrySummary[] {
  return entries.filter((entry) => entry.origin === origin)
}

export type BrowserPasswordAgentEntryChoice =
  | { kind: 'one'; entry: BrowserPasswordEntrySummary }
  | { kind: 'ambiguous'; candidates: BrowserPasswordEntrySummary[] }
  | { kind: 'none'; detail: string }

export function chooseBrowserPasswordAgentEntry(
  origin: string,
  exact: readonly BrowserPasswordEntrySummary[],
  selector: { entryId?: string; username?: string }
): BrowserPasswordAgentEntryChoice {
  if (selector.entryId !== undefined) {
    const entry = exact.find((candidate) => candidate.id === selector.entryId)
    return entry
      ? { kind: 'one', entry }
      : { kind: 'none', detail: `No saved login with that id for ${origin}.` }
  }
  const matching =
    selector.username === undefined
      ? [...exact]
      : exact.filter((candidate) => candidate.username === selector.username)
  if (matching.length === 1) {
    return { kind: 'one', entry: matching[0] }
  }
  if (matching.length > 1) {
    return { kind: 'ambiguous', candidates: matching }
  }
  return {
    kind: 'none',
    detail:
      selector.username === undefined
        ? `No saved login for ${origin}.`
        : `No saved login for that username on ${origin}.`
  }
}

/** The status for a preload answer that ends the login before any submit verdict. */
export function browserPasswordAgentResultForFill(
  outcome: BrowserPasswordAgentFillOutcome | null,
  submitted: boolean,
  entryId: string
): BrowserPasswordAgentLoginResult | null {
  switch (outcome) {
    case null:
      return {
        status: 'timeout',
        entryId,
        detail: 'The page did not answer the fill in time. Reload it and run login again.'
      }
    case 'challenge':
      return {
        status: 'needs_human',
        entryId,
        detail:
          'The page shows a one-time code, CAPTCHA, passkey or device check. Ask the user to finish it.'
      }
    case 'username-mismatch':
      return {
        status: 'needs_human',
        entryId,
        detail:
          'The sign-in form has a different account fixed in place. Ask the user which account to use.'
      }
    case 'no-form':
    case 'field-gone':
    case 'not-visible':
    case 'not-editable':
      return {
        status: 'no_login_form',
        entryId,
        detail: 'No visible, editable sign-in form on this page. Open the sign-in page first.'
      }
    case 'filled-username':
      return {
        status: 'filled',
        entryId,
        detail: submitted
          ? 'Only a username step was on the page; Orca filled and submitted it. Run login again on the password step.'
          : 'Only a username step was on the page; Orca filled it. Continue, then run login again on the password step.'
      }
    case 'filled':
      return submitted
        ? null
        : {
            status: 'filled',
            entryId,
            detail:
              'Filled the sign-in form. Submit it with a click; script and value reads stay blocked on this page until it loads a new one.'
          }
  }
}

/** The status once the login tracker judged a submitted login. */
export function browserPasswordAgentResultForVerdict(
  verdict: BrowserPasswordLoginOutcome | 'deadline',
  challengeShowing: boolean,
  entryId: string
): BrowserPasswordAgentLoginResult {
  if (challengeShowing && verdict !== 'abandoned' && verdict !== 'deadline') {
    return {
      status: 'needs_human',
      entryId,
      detail:
        'After sign-in the site asks for a one-time code, CAPTCHA, passkey or device check. Ask the user to finish it.'
    }
  }
  switch (verdict) {
    case 'succeeded':
      return { status: 'signed_in', entryId }
    case 'failed':
      return {
        status: 'failed',
        entryId,
        detail:
          'The site rejected the sign-in. Orca will not retry; ask the user to check the saved login.'
      }
    case 'unconfirmed':
      return {
        status: 'timeout',
        entryId,
        detail:
          'The sign-in form was still on the page a few seconds after the submit, so Orca could not tell whether it worked. Take a snapshot to see where the page is before trying again.'
      }
    case 'abandoned':
      return {
        status: 'timeout',
        entryId,
        detail: 'The page went somewhere else before the sign-in could be judged.'
      }
    case 'deadline':
      return {
        status: 'timeout',
        entryId,
        detail: 'No sign-in verdict in time. Take a snapshot to see where the page is.'
      }
  }
}

const FILL_OUTCOMES: readonly BrowserPasswordAgentFillOutcome[] = [
  'filled',
  'filled-username',
  'no-form',
  'challenge',
  'field-gone',
  'not-visible',
  'not-editable',
  'username-mismatch'
]

function isFillOutcome(value: unknown): value is BrowserPasswordAgentFillOutcome {
  return FILL_OUTCOMES.some((outcome) => outcome === value)
}

/** The preload's fill answer for this request, or null for anything else. */
export function readBrowserPasswordAgentFillReply(
  value: unknown,
  requestId: string
): { outcome: BrowserPasswordAgentFillOutcome; submitted: boolean } | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const reply: Record<string, unknown> = { ...value }
  const outcome = reply.outcome
  if (reply.requestId !== requestId || !isFillOutcome(outcome)) {
    return null
  }
  return { outcome, submitted: reply.submitted === true }
}

// Preload answers that mean it wrote no password. Any other answer, or none, keeps the page
// guarded: 'field-gone' can come after a partial write, and a timeout tells us nothing.
const NOTHING_SECRET_WRITTEN: ReadonlySet<BrowserPasswordAgentFillOutcome> = new Set([
  'no-form',
  'challenge',
  'not-visible',
  'not-editable',
  'username-mismatch',
  'filled-username'
])

export function browserPasswordAgentFillWroteNoPassword(
  outcome: BrowserPasswordAgentFillOutcome
): boolean {
  return NOTHING_SECRET_WRITTEN.has(outcome)
}
