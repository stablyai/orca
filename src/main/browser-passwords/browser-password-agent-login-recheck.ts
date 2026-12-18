/** What can change while the user confirms an agent login, checked again in the page's turn. */
import type { WebContents } from 'electron'
import type { BrowserPasswordEntrySummary } from '../../shared/browser/passwords/browser-passwords-types'
import type { BrowserPasswordAgentLoginResult } from '../../shared/browser/passwords/browser-password-agent-login'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import {
  BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL,
  decideBrowserPasswordAgentAccess,
  isAgentUseOff
} from './browser-password-agent-access-rule'
import { toBrowserPasswordOrigin } from './browser-password-origin'

export const BROWSER_PASSWORD_AGENT_CHANGED_DETAIL =
  'This saved login was edited or removed while the user was confirming. Nothing was filled; tell the user, and run login again only if they ask.'

export const BROWSER_PASSWORD_AGENT_RULE_CHANGED_DETAIL =
  'This saved login no longer lets your bot sign in without asking. Nothing was filled; run login again to ask the user.'

/** An approved use, as it stood when it was approved. */
export type BrowserPasswordAgentApprovedUse = {
  frame: WebContents['mainFrame']
  /** The page's origin when the login began. */
  origin: string
  entry: BrowserPasswordEntrySummary
  /** The caller an allow rule let in, or null when a person approved this use. */
  allowedByRuleFor: BrowserPasswordAgentAuditCaller | null
}

export function recheckBrowserPasswordAgentLogin(
  guest: WebContents,
  { frame, origin, entry, allowedByRuleFor }: BrowserPasswordAgentApprovedUse,
  /** Why capture, interception or agent script would see the password now, or null. */
  taint: () => string | null,
  /** The same login as the vault lists it for this origin now, if it still does. */
  current: () => BrowserPasswordEntrySummary | undefined
): BrowserPasswordAgentLoginResult | null {
  // Why again after the prompt: the page can navigate, and the agent can run script, while it is up.
  if (
    guest.isDestroyed() ||
    frame.isDestroyed() ||
    frame.detached ||
    frame !== guest.mainFrame ||
    toBrowserPasswordOrigin(frame.origin) !== origin
  ) {
    return {
      status: 'no_login_form',
      entryId: entry.id,
      detail: 'The page changed while the user was confirming. Nothing was filled; run login again.'
    }
  }
  // Capture or interception the agent started while the user was confirming would record the submit.
  const tainted = taint()
  if (tainted) {
    return { status: 'page_tainted', entryId: entry.id, detail: tainted }
  }
  // The user can turn agent use off for this login, or edit it, while the prompt is up.
  const now = current()
  if (now && isAgentUseOff(now)) {
    return { status: 'denied', entryId: entry.id, detail: BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL }
  }
  // An allow rule was read before the started line was written, and the owner can change it meanwhile.
  if (
    now &&
    allowedByRuleFor &&
    decideBrowserPasswordAgentAccess(now.agentAccess, allowedByRuleFor) !== 'allow'
  ) {
    return {
      status: 'denied',
      entryId: entry.id,
      detail: BROWSER_PASSWORD_AGENT_RULE_CHANGED_DETAIL
    }
  }
  // The fill sends this username with the current password; both must come from the same login.
  if (!now || now.username !== entry.username) {
    return {
      status: 'needs_human',
      entryId: entry.id,
      detail: BROWSER_PASSWORD_AGENT_CHANGED_DETAIL
    }
  }
  return null
}
