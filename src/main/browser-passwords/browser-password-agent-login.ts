/**
 * Signs a browser tab in with a saved login on an agent's behalf. The agent names the tab and at
 * most which login; a person confirms each use unless the login allows that verified bot, and agent
 * use can be off for a login; the password goes from the vault to the tab's preload and nowhere
 * else. Results carry ids, origins, usernames and a status, never a value. Every `login` call leaves
 * one sealed line in the agent login record (browser-password-agent-audit-log.ts).
 */
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import {
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS,
  type BrowserPasswordEntrySummary
} from '../../shared/browser/passwords/browser-passwords-types'
import type {
  BrowserPasswordAgentFillRequest,
  BrowserPasswordAgentLoginResult,
  BrowserPasswordAgentLoginsResult
} from '../../shared/browser/passwords/browser-password-agent-login'
import { BrowserError } from '../browser/browser-error'
import type {
  BrowserPasswordAgentAuditCaller,
  BrowserPasswordAgentAuditRecord
} from '../../shared/browser/passwords/browser-password-agent-access'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import {
  BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL,
  approveBrowserPasswordAgentUse,
  browserPasswordAgentAuditCaller,
  chooseBrowserPasswordEntryForAgent,
  isAgentUseOff,
  type BrowserPasswordAgentBot
} from './browser-password-agent-access-rule'
import {
  decideBrowserPasswordAgentUse,
  type BrowserPasswordAgentDecision,
  type BrowserPasswordAgentUse
} from './browser-password-agent-approval'
import { browserPasswordAgentAuditLog } from './browser-password-agent-audit-log'
import {
  browserPasswordAgentAuditRecord,
  newBrowserPasswordAgentAuditTrail,
  type BrowserPasswordAgentAuditTrail
} from './browser-password-agent-audit-record'
import {
  browserPasswordAgentFillWroteNoPassword,
  browserPasswordAgentResultForFill,
  browserPasswordAgentResultForVerdict,
  exactOriginBrowserPasswordEntries,
  readBrowserPasswordAgentFillReply,
  toBrowserPasswordAgentLoginEntry
} from './browser-password-agent-login-rules'
import {
  browserPasswordAgentTaint,
  clearBrowserPasswordAgentFilled,
  markBrowserPasswordAgentFilled
} from './browser-password-agent-page-guard'
import {
  browserPasswordAgentGuest,
  requestBrowserPasswordAgentReply
} from './browser-password-agent-guests'
import {
  awaitBrowserPasswordAgentVerdict,
  probeBrowserPasswordAgentChallenge,
  type BrowserPasswordAgentGuestRequest,
  type BrowserPasswordAgentWait
} from './browser-password-agent-login-verdict'
import type { BrowserPasswordLoginTracker } from './browser-password-login-tracker'
import { toBrowserPasswordOrigin } from './browser-password-origin'
import type { BrowserPasswordStore } from './browser-password-store'
import { browserPasswordVaultForGuest } from './browser-password-vault-access'
import { KNOWN_SECRET_MIN_LENGTH } from '../../shared/observability/known-secret-values'

export const BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE = 'browser_password_unavailable'

export const BROWSER_PASSWORD_AGENT_SHORT_PASSWORD_DETAIL = `This saved password is shorter than ${KNOWN_SECRET_MIN_LENGTH} characters, too short for Orca to keep out of what you read from the page, so Orca did not fill it. Ask the user to sign in themselves.`

const FILL_REPLY_TIMEOUT_MS = 5000

export type BrowserPasswordAgentLoginInput = {
  guestWebContentsId: number
  entryId?: string
  username?: string
  submit: boolean
  caller: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  /** The bot main verified from the run's Orca token; the only caller an allow rule can match. */
  bot: BrowserPasswordAgentBot
  /**
   * Why network capture or interception on this tab would record the password, or null when neither
   * is on. A live check: asked before the prompt and again right before the fill.
   */
  networkTaint: () => string | null
}

type AgentLoginGuest = {
  guest: WebContents
  browserProfileId: string
  tracker: Pick<BrowserPasswordLoginTracker, 'awaitNextAttemptOutcome'>
  vault: Pick<BrowserPasswordStore, 'list' | 'getPassword' | 'markUsed'>
  /** Hides the fill picker, which would otherwise offer the same login beside the agent's fill. */
  clearFocus: () => void
}

export type BrowserPasswordAgentLoginDeps = {
  resolveGuest: (guestWebContentsId: number) => AgentLoginGuest | null
  decide: (use: BrowserPasswordAgentUse) => Promise<BrowserPasswordAgentDecision>
  request: BrowserPasswordAgentGuestRequest
  wait: BrowserPasswordAgentWait
  audit: (record: BrowserPasswordAgentAuditRecord) => Promise<void>
}

const defaultDeps: BrowserPasswordAgentLoginDeps = {
  resolveGuest: (guestWebContentsId) => {
    const state = browserPasswordAgentGuest(guestWebContentsId)
    const target = state ? browserPasswordVaultForGuest(state.guest) : null
    return state && target ? { ...state, ...target } : null
  },
  decide: decideBrowserPasswordAgentUse,
  request: (guest, channel, request, timeoutMs) =>
    requestBrowserPasswordAgentReply(guest.id, guest.mainFrame, channel, request, timeoutMs),
  wait: (delayMs) => {
    let timer: NodeJS.Timeout | undefined
    const promise = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, delayMs)
    })
    return { promise, cancel: () => clearTimeout(timer) }
  },
  audit: (record) => browserPasswordAgentAuditLog().append(record)
}

function requireGuest(
  deps: BrowserPasswordAgentLoginDeps,
  guestWebContentsId: number,
  trail?: BrowserPasswordAgentAuditTrail
): AgentLoginGuest {
  const resolved = deps.resolveGuest(guestWebContentsId)
  if (trail && resolved) {
    trail.browserProfileId = resolved.browserProfileId
  }
  if (!resolved || resolved.guest.isDestroyed()) {
    throw new BrowserError(
      BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE,
      'Saved passwords are not available in this tab: its browser profile has no Orca password vault, or the vault is locked. Saved logins work in Orca desktop browser tabs only.'
    )
  }
  return resolved
}

function exactEntries(
  vault: AgentLoginGuest['vault'],
  origin: string
): BrowserPasswordEntrySummary[] {
  const listed = vault.list()
  if (!listed.ok) {
    throw new BrowserError(
      BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE,
      'Orca could not read its saved passwords for this browser profile.'
    )
  }
  return exactOriginBrowserPasswordEntries(origin, listed.value)
}

/**
 * Saved logins for exactly this tab's origin that agents may use: id, origin, username and last
 * use, nothing more. Logins with agent use off are left out.
 */
export function listBrowserPasswordLoginsForAgent(
  guestWebContentsId: number,
  deps: BrowserPasswordAgentLoginDeps = defaultDeps
): BrowserPasswordAgentLoginsResult {
  const { guest, vault } = requireGuest(deps, guestWebContentsId)
  const origin = toBrowserPasswordOrigin(guest.mainFrame.origin)
  if (!origin) {
    return { origin: '', entries: [] }
  }
  const usable = exactEntries(vault, origin).filter((entry) => !isAgentUseOff(entry))
  return { origin, entries: usable.map(toBrowserPasswordAgentLoginEntry) }
}

/**
 * Fills (and optionally submits) a saved login into a desktop browser tab for an agent, and records
 * the call, whatever its result, in the agent login record once it ends.
 */
export async function loginWithBrowserPasswordForAgent(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps = defaultDeps
): Promise<BrowserPasswordAgentLoginResult> {
  const trail = newBrowserPasswordAgentAuditTrail()
  const caller = browserPasswordAgentAuditCaller(input.caller, input.agentSessionId, input.bot)
  let result: BrowserPasswordAgentLoginResult | null = null
  try {
    result = await signIn(input, deps, trail, caller)
    return result
  } finally {
    await deps.audit(browserPasswordAgentAuditRecord(trail, caller, result, Date.now()))
  }
}

async function signIn(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps,
  trail: BrowserPasswordAgentAuditTrail,
  caller: BrowserPasswordAgentAuditCaller
): Promise<BrowserPasswordAgentLoginResult> {
  const { guest, tracker, vault, clearFocus } = requireGuest(deps, input.guestWebContentsId, trail)
  const frame = guest.mainFrame
  const origin = toBrowserPasswordOrigin(frame.origin)
  trail.pageOrigin = origin
  if (!origin) {
    return {
      status: 'no_vault_item',
      detail: 'This page has no web origin to match saved logins against.'
    }
  }
  const choice = chooseBrowserPasswordEntryForAgent(origin, exactEntries(vault, origin), {
    entryId: input.entryId,
    username: input.username
  })
  if (choice.kind === 'off') {
    trail.approval = 'denied'
    return {
      status: 'denied',
      entryId: choice.entryId,
      detail: BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL
    }
  }
  if (choice.kind === 'none') {
    return { status: 'no_vault_item', detail: choice.detail }
  }
  if (choice.kind === 'ambiguous') {
    return {
      status: 'ambiguous',
      candidates: choice.candidates.map(toBrowserPasswordAgentLoginEntry),
      detail: 'Several saved logins fit. Run login again with --entry <id>.'
    }
  }
  const { entry } = choice
  trail.entryId = entry.id
  const taintBefore = browserPasswordAgentTaint(guest.id) ?? input.networkTaint()
  if (taintBefore) {
    return { status: 'page_tainted', entryId: entry.id, detail: taintBefore }
  }

  const refused = await approveBrowserPasswordAgentUse(deps.decide, input, caller, entry, trail)
  if (refused) {
    return { status: 'denied', entryId: entry.id, detail: refused }
  }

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
  const taintAfter = browserPasswordAgentTaint(guest.id) ?? input.networkTaint()
  if (taintAfter) {
    return { status: 'page_tainted', entryId: entry.id, detail: taintAfter }
  }
  // Why again: the user can turn agent use off for this login while the prompt is up.
  if (exactEntries(vault, origin).some((now) => now.id === entry.id && isAgentUseOff(now))) {
    return { status: 'denied', entryId: entry.id, detail: BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL }
  }
  const password = vault.getPassword(entry.id)
  if (!password.ok) {
    throw new BrowserError(
      BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE,
      'Orca could not open this saved login.'
    )
  }
  // Why: replies are scrubbed of the filled value, and a short one would both blank ordinary page
  // text and let an agent guess it by writing candidates into the page and watching for [redacted].
  if (password.value.length < KNOWN_SECRET_MIN_LENGTH) {
    return {
      status: 'needs_human',
      entryId: entry.id,
      detail: BROWSER_PASSWORD_AGENT_SHORT_PASSWORD_DETAIL
    }
  }

  const request: BrowserPasswordAgentFillRequest = {
    requestId: randomUUID(),
    username: entry.username || null,
    password: password.value,
    submit: input.submit
  }
  // Listen before sending: the submit can reach the tracker before the fill reply reaches us.
  const verdict = input.submit ? awaitBrowserPasswordAgentVerdict(deps.wait, tracker) : null
  // Same tick as the last taint check; from here script and value reads are refused on this page.
  const fill = markBrowserPasswordAgentFilled(guest.id, password.value)
  clearFocus()
  const reply = readBrowserPasswordAgentFillReply(
    await deps.request(
      guest,
      BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentFill,
      request,
      FILL_REPLY_TIMEOUT_MS
    ),
    request.requestId
  )
  // Only this fill's mark: an earlier or overlapping login may have put a password here.
  if (reply && browserPasswordAgentFillWroteNoPassword(reply.outcome)) {
    clearBrowserPasswordAgentFilled(guest.id, fill)
  }
  if (reply?.outcome === 'filled') {
    vault.markUsed(entry.id)
  }
  const early = browserPasswordAgentResultForFill(
    reply?.outcome ?? null,
    reply?.submitted ?? false,
    entry.id
  )
  if (early || !verdict) {
    verdict?.cancel()
    return early ?? { status: 'filled', entryId: entry.id }
  }
  const outcome = await verdict.verdict
  verdict.cancel()
  const challenge =
    outcome === 'deadline' || outcome === 'abandoned'
      ? false
      : await probeBrowserPasswordAgentChallenge(deps.request, guest)
  return browserPasswordAgentResultForVerdict(outcome, challenge, entry.id)
}
