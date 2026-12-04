/**
 * Signs a browser tab in with a saved login on an agent's behalf. The agent names the tab and at
 * most which login; a person confirms each use unless the login allows that verified bot, and agent
 * use can be off for a login; the password goes from the vault to the tab's preload and nowhere
 * else. Results carry ids, origins, usernames and a status, never a value. Every `login` call leaves
 * one sealed line in the agent login record (browser-password-agent-audit-log.ts), and an approved
 * one a `started` line before it, on disk before the password leaves the vault. When that line can't
 * be written the call fills nothing and ends `failed`.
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
import { newSealedAuditUseId, recordBeforeUse } from '../agent-secrets/sealed-audit-log'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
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
  browserPasswordAgentAuditAttempt,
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
  defaultBrowserPasswordAgentLoginDeps,
  type AgentLoginGuest,
  type BrowserPasswordAgentLoginDeps
} from './browser-password-agent-login-deps'
import {
  browserPasswordAgentTaint,
  clearBrowserPasswordAgentFilled,
  markBrowserPasswordAgentFilled
} from './browser-password-agent-page-guard'
import {
  awaitBrowserPasswordAgentVerdict,
  settleBrowserPasswordAgentVerdict,
  type BrowserPasswordAgentVerdictWait
} from './browser-password-agent-login-verdict'
import { toBrowserPasswordOrigin } from './browser-password-origin'

export const BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE = 'browser_password_unavailable'

export const BROWSER_PASSWORD_AGENT_NOT_RECORDED_DETAIL =
  'Orca could not record this use, so it did not fill the password. Ask the user to check that Orca can write to its data folder.'

export const BROWSER_PASSWORD_AGENT_BUSY_CODE = 'browser_password_busy'

export const BROWSER_PASSWORD_AGENT_CHANGED_DETAIL =
  'This saved login was edited or removed while the user was confirming. Nothing was filled; tell the user, and run login again only if they ask.'

// Why one at a time per tab: its login tracker hears one next submit, so two logins there at once
// could each get the other's verdict, and two prompts for one page confuse the person answering.
const loginsRunning = new Set<number>()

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
  /**
   * Runs the fill in the page's command turn, after the agent commands queued before it. A capture,
   * route, screenshot or download already under way then ends, and shows in networkTaint, first.
   */
  inPageTurn: <T>(work: () => Promise<T>) => Promise<T>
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
  deps: BrowserPasswordAgentLoginDeps = defaultBrowserPasswordAgentLoginDeps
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
 * the call, whatever its result, in the agent login record once it ends. That last write can fail
 * after the fill; it only warns, and the `started` line stays as the record of the fill.
 */
export async function loginWithBrowserPasswordForAgent(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps = defaultBrowserPasswordAgentLoginDeps
): Promise<BrowserPasswordAgentLoginResult> {
  const trail = newBrowserPasswordAgentAuditTrail()
  const caller = browserPasswordAgentAuditCaller(input.caller, input.agentSessionId, input.bot)
  let result: BrowserPasswordAgentLoginResult | null = null
  const tab = input.guestWebContentsId
  const busy = loginsRunning.has(tab)
  try {
    if (busy) {
      throw new BrowserError(
        BROWSER_PASSWORD_AGENT_BUSY_CODE,
        'Another login is already running in this tab. Nothing was filled; wait for it to finish, then run login again.'
      )
    }
    loginsRunning.add(tab)
    result = await signIn(input, deps, trail, caller)
    return result
  } finally {
    if (!busy) {
      loginsRunning.delete(tab)
    }
    await deps.audit(browserPasswordAgentAuditRecord(trail, caller, result, Date.now()))
  }
}

async function signIn(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps,
  trail: BrowserPasswordAgentAuditTrail,
  caller: BrowserPasswordAgentAuditCaller
): Promise<BrowserPasswordAgentLoginResult> {
  const resolved = requireGuest(deps, input.guestWebContentsId, trail)
  const { guest, vault } = resolved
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
  // Why: no password leaves the vault for a page unless the record already says so.
  trail.useId = newSealedAuditUseId()
  const used = await recordBeforeUse(
    deps.audit,
    [browserPasswordAgentAuditAttempt(trail, caller, Date.now())],
    () => fillApproved(input, deps, resolved, frame, origin, entry)
  )
  return used.recorded
    ? used.value
    : { status: 'failed', entryId: entry.id, detail: BROWSER_PASSWORD_AGENT_NOT_RECORDED_DETAIL }
}

/** The rest of an approved call, once its `started` line is on disk. */
async function fillApproved(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps,
  resolved: AgentLoginGuest,
  frame: WebContents['mainFrame'],
  origin: string,
  entry: BrowserPasswordEntrySummary
): Promise<BrowserPasswordAgentLoginResult> {
  const sent = await input.inPageTurn(() => sendFill(input, deps, resolved, frame, origin, entry))
  if ('status' in sent) {
    return sent
  }
  // Outside the page's turn: the agent's later commands on the page need not wait on the site.
  const { outcome, challenge } = await settleBrowserPasswordAgentVerdict(
    deps.request,
    resolved.guest,
    sent
  )
  return browserPasswordAgentResultForVerdict(outcome, challenge, entry.id)
}

/** Checks the page again and fills it; a submit's verdict is left to wait for. */
async function sendFill(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps,
  { guest, tracker, vault, clearFocus }: AgentLoginGuest,
  frame: WebContents['mainFrame'],
  origin: string,
  entry: BrowserPasswordEntrySummary
): Promise<BrowserPasswordAgentLoginResult | BrowserPasswordAgentVerdictWait> {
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
  // Why again: the user can turn agent use off for this login, or edit it, while the prompt is up.
  const now = exactEntries(vault, origin).find((listed) => listed.id === entry.id)
  if (now && isAgentUseOff(now)) {
    return {
      status: 'denied',
      entryId: entry.id,
      detail: BROWSER_PASSWORD_AGENT_ACCESS_OFF_DETAIL
    }
  }
  // The fill sends this username with the password read below; both must come from the same login.
  if (!now || now.username !== entry.username) {
    return {
      status: 'needs_human',
      entryId: entry.id,
      detail: BROWSER_PASSWORD_AGENT_CHANGED_DETAIL
    }
  }
  const password = vault.getPassword(entry.id)
  if (!password.ok) {
    throw new BrowserError(
      BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE,
      'Orca could not open this saved login.'
    )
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
  const fill = markBrowserPasswordAgentFilled(guest.id)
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
  // Only this fill's mark: an earlier login may have put a password here.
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
  return verdict
}
