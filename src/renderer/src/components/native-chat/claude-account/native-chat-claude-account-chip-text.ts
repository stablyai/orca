import type { AgentSessionClaudeAccountName } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'

/** The chip's visible text: `lead` gives way first when space runs out, `tail` keeps its place. */
export type ClaudeAccountChipText = { lead: string; tail: string }

// A saved label longer than this can clip to the same start as another, so the email shows instead.
const LABEL_MAX = 24
// The characters an email gets in the chip; the local part takes what its domain leaves, at least
// a few, so it is cut with its own ellipsis right before the domain instead of by the chip's width.
const EMAIL_BUDGET = 30
const LOCAL_MIN = 4
// A longer domain is cut in its middle, keeping its start and its end: two domains can differ
// anywhere, and a whole label dropped from the middle may be the one that tells them apart.
const DOMAIN_MAX = 28

// A label that is, or holds, an email reads like one.
const HOLDS_EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/

// Code points, so a cut never splits a character made of two UTF-16 units.
const chars = (text: string): string[] => Array.from(text)

function cutEnd(text: string, max: number): string {
  const all = chars(text)
  return all.length > max ? `${all.slice(0, max - 1).join('')}…` : text
}

function cutMiddle(text: string, max: number): string {
  const all = chars(text)
  if (all.length <= max) {
    return text
  }
  const head = Math.ceil((max - 1) / 2)
  return `${all.slice(0, head).join('')}…${all.slice(all.length - (max - 1 - head)).join('')}`
}

function shortenDomain(domain: string): string {
  return cutMiddle(domain, DOMAIN_MAX)
}

/** An email keeps its domain visible and gives up its local part first, so two accounts that
 *  share a local part on different domains still look different. */
function emailText(email: string): ClaudeAccountChipText {
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) {
    return { lead: email, tail: '' }
  }
  const tail = `@${shortenDomain(email.slice(at + 1))}`
  const budget = Math.max(LOCAL_MIN, EMAIL_BUDGET - chars(tail).length)
  return { lead: cutEnd(email.slice(0, at), budget), tail }
}

/** A saved account's own label when it is short and holds no email; otherwise (an email-like
 *  label, a long one, or none) the sign-in email. */
export function claudeAccountChipName(
  account: AgentSessionClaudeAccountName
): ClaudeAccountChipText {
  const label = account.displayName?.trim()
  return label && chars(label).length <= LABEL_MAX && !HOLDS_EMAIL.test(label)
    ? { lead: label, tail: '' }
    : emailText(account.email)
}

/** System default covering a saved account's login: `withAccount` names it with a short System
 *  default prefix. The account's tail keeps its place when the template ends with the account. */
export function claudeSystemDefaultChipName(
  systemDefault: string,
  signedInAs: AgentSessionClaudeAccountName | undefined,
  withAccount: (account: string) => string
): ClaudeAccountChipText {
  if (!signedInAs) {
    return { lead: systemDefault, tail: '' }
  }
  const name = claudeAccountChipName(signedInAs)
  const text = withAccount(`${name.lead}${name.tail}`)
  return name.tail && text.endsWith(name.tail)
    ? { lead: text.slice(0, text.length - name.tail.length), tail: name.tail }
    : { lead: text, tail: '' }
}
