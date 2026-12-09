import type { AgentSessionClaudeAccountName } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'

/** The chip's visible text: `lead` truncates when space runs out, `tail` always stays visible. */
export type ClaudeAccountChipText = { lead: string; tail: string }

// Past this, a domain is shortened in its middle so its first label (the part that usually tells
// two organizations apart) and its ending both stay in the chip's width.
const DOMAIN_MAX_LENGTH = 22
const DOMAIN_HEAD = 12
const DOMAIN_END = 8

// The characters an email gets in the chip; the local part takes what its domain leaves, at least
// a few, so it is cut with its own ellipsis right before the domain instead of by the chip's width.
const EMAIL_BUDGET = 26
const LOCAL_MIN = 4

const EMAIL_LIKE = /\S@\S/

function shortenLocal(local: string, budget: number): string {
  return local.length > budget ? `${local.slice(0, budget - 1)}…` : local
}

function shortenDomain(domain: string): string {
  return domain.length > DOMAIN_MAX_LENGTH
    ? `${domain.slice(0, DOMAIN_HEAD)}…${domain.slice(-DOMAIN_END)}`
    : domain
}

/** An email keeps its domain visible and gives up its local part first, so two accounts that
 *  share a local part on different domains still look different. */
function emailText(email: string): ClaudeAccountChipText {
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) {
    return { lead: email, tail: '' }
  }
  const tail = `@${shortenDomain(email.slice(at + 1))}`
  return {
    lead: shortenLocal(email.slice(0, at), Math.max(LOCAL_MIN, EMAIL_BUDGET - tail.length)),
    tail
  }
}

/** A saved account's own label when it has one that isn't an email; an email-like label (an email,
 *  or one with an email in it) or none falls back to the sign-in email. */
export function claudeAccountChipName(
  account: AgentSessionClaudeAccountName
): ClaudeAccountChipText {
  const label = account.displayName?.trim()
  return label && !EMAIL_LIKE.test(label) ? { lead: label, tail: '' } : emailText(account.email)
}

/** System default covering a saved account's login: `withAccount` puts a short System default
 *  prefix before that account's name, whose tail stays visible. */
export function claudeSystemDefaultChipName(
  systemDefault: string,
  signedInAs: AgentSessionClaudeAccountName | undefined,
  withAccount: (account: string) => string
): ClaudeAccountChipText {
  if (!signedInAs) {
    return { lead: systemDefault, tail: '' }
  }
  const name = claudeAccountChipName(signedInAs)
  return { lead: withAccount(name.lead), tail: name.tail }
}
