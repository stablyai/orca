/**
 * Signs a browser tab in with a saved login on an agent's behalf. The agent names the tab and at
 * most which login; a person confirms every use; the password goes from the vault to the tab's
 * preload and nowhere else. Results carry ids, origins, usernames and a status, never a value.
 */
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import {
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS,
  type BrowserPasswordEntrySummary
} from '../../shared/browser/passwords/browser-passwords-types'
import type {
  BrowserPasswordAgentChallengeProbe,
  BrowserPasswordAgentFillRequest,
  BrowserPasswordAgentLoginResult,
  BrowserPasswordAgentLoginsResult
} from '../../shared/browser/passwords/browser-password-agent-login'
import { BrowserError } from '../browser/browser-error'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import {
  decideBrowserPasswordAgentUse,
  type BrowserPasswordAgentDecision,
  type BrowserPasswordAgentUse
} from './browser-password-agent-approval'
import {
  browserPasswordAgentFillWroteNoPassword,
  browserPasswordAgentResultForFill,
  browserPasswordAgentResultForVerdict,
  chooseBrowserPasswordAgentEntry,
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
import type {
  BrowserPasswordLoginOutcome,
  BrowserPasswordLoginTracker
} from './browser-password-login-tracker'
import { toBrowserPasswordOrigin } from './browser-password-origin'
import type { BrowserPasswordStore } from './browser-password-store'
import { browserPasswordVaultForGuest } from './browser-password-vault-access'

export const BROWSER_PASSWORD_AGENT_UNAVAILABLE_CODE = 'browser_password_unavailable'

const FILL_REPLY_TIMEOUT_MS = 5000
const PROBE_REPLY_TIMEOUT_MS = 2000
// The tracker needs up to 6 s for a same-page failure and 2.5 s after the next page is ready.
const VERDICT_DEADLINE_MS = 20_000

export type BrowserPasswordAgentLoginInput = {
  guestWebContentsId: number
  entryId?: string
  username?: string
  submit: boolean
  caller: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  /** Set by the runtime when network capture or interception is on for this tab. */
  networkTaint: string | null
}

type AgentLoginGuest = {
  guest: WebContents
  tracker: Pick<BrowserPasswordLoginTracker, 'awaitNextAttemptOutcome'>
  vault: Pick<BrowserPasswordStore, 'list' | 'getPassword' | 'markUsed'>
  /** Hides the fill picker, which would otherwise offer the same login beside the agent's fill. */
  clearFocus: () => void
}

export type BrowserPasswordAgentLoginDeps = {
  resolveGuest: (guestWebContentsId: number) => AgentLoginGuest | null
  decide: (use: BrowserPasswordAgentUse) => Promise<BrowserPasswordAgentDecision>
  request: (
    guest: WebContents,
    channel: string,
    request: { requestId: string },
    timeoutMs: number
  ) => Promise<unknown>
  wait: (delayMs: number) => { promise: Promise<void>; cancel: () => void }
}

const defaultDeps: BrowserPasswordAgentLoginDeps = {
  resolveGuest: (guestWebContentsId) => {
    const state = browserPasswordAgentGuest(guestWebContentsId)
    const target = state ? browserPasswordVaultForGuest(state.guest) : null
    return state && target ? { ...state, vault: target.vault } : null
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
  }
}

function requireGuest(
  deps: BrowserPasswordAgentLoginDeps,
  guestWebContentsId: number
): AgentLoginGuest {
  const resolved = deps.resolveGuest(guestWebContentsId)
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

/** Saved logins for exactly this tab's origin: id, origin, username and last use, nothing more. */
export function listBrowserPasswordLoginsForAgent(
  guestWebContentsId: number,
  deps: BrowserPasswordAgentLoginDeps = defaultDeps
): BrowserPasswordAgentLoginsResult {
  const { guest, vault } = requireGuest(deps, guestWebContentsId)
  const origin = toBrowserPasswordOrigin(guest.mainFrame.origin)
  if (!origin) {
    return { origin: '', entries: [] }
  }
  return { origin, entries: exactEntries(vault, origin).map(toBrowserPasswordAgentLoginEntry) }
}

async function probeChallenge(
  deps: BrowserPasswordAgentLoginDeps,
  guest: WebContents
): Promise<boolean> {
  if (guest.isDestroyed()) {
    return false
  }
  const probe: BrowserPasswordAgentChallengeProbe = { requestId: randomUUID() }
  const reply = await deps.request(
    guest,
    BROWSER_PASSWORDS_TO_GUEST_CHANNELS.agentProbe,
    probe,
    PROBE_REPLY_TIMEOUT_MS
  )
  return (
    typeof reply === 'object' &&
    reply !== null &&
    'challenge' in reply &&
    'requestId' in reply &&
    reply.requestId === probe.requestId &&
    reply.challenge === true
  )
}

function awaitVerdict(
  deps: BrowserPasswordAgentLoginDeps,
  tracker: AgentLoginGuest['tracker']
): { verdict: Promise<BrowserPasswordLoginOutcome | 'deadline'>; cancel: () => void } {
  let stopListening = (): void => {}
  const deadline = deps.wait(VERDICT_DEADLINE_MS)
  const verdict = new Promise<BrowserPasswordLoginOutcome | 'deadline'>((resolve) => {
    stopListening = tracker.awaitNextAttemptOutcome(resolve)
    void deadline.promise.then(() => resolve('deadline'))
  })
  return {
    verdict,
    cancel: () => {
      stopListening()
      deadline.cancel()
    }
  }
}

/** Fills (and optionally submits) a saved login into a desktop browser tab for an agent. */
export async function loginWithBrowserPasswordForAgent(
  input: BrowserPasswordAgentLoginInput,
  deps: BrowserPasswordAgentLoginDeps = defaultDeps
): Promise<BrowserPasswordAgentLoginResult> {
  const { guest, tracker, vault, clearFocus } = requireGuest(deps, input.guestWebContentsId)
  const frame = guest.mainFrame
  const origin = toBrowserPasswordOrigin(frame.origin)
  if (!origin) {
    return {
      status: 'no_vault_item',
      detail: 'This page has no web origin to match saved logins against.'
    }
  }
  const choice = chooseBrowserPasswordAgentEntry(origin, exactEntries(vault, origin), {
    entryId: input.entryId,
    username: input.username
  })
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
  const taintBefore = browserPasswordAgentTaint(guest.id) ?? input.networkTaint
  if (taintBefore) {
    return { status: 'page_tainted', entryId: entry.id, detail: taintBefore }
  }

  const decision = await deps.decide({
    caller: input.caller,
    agentSessionId: input.agentSessionId,
    origin,
    username: entry.username,
    entryId: entry.id
  })
  if (!decision.allowed) {
    return {
      status: 'denied',
      entryId: entry.id,
      detail:
        decision.reason === 'declined'
          ? 'The user declined. Nothing was filled.'
          : 'Orca could not ask the user (Touch ID is set up but cannot prompt right now). Nothing was filled.'
    }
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
  const taintAfter = browserPasswordAgentTaint(guest.id)
  if (taintAfter) {
    return { status: 'page_tainted', entryId: entry.id, detail: taintAfter }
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
  const verdict = input.submit ? awaitVerdict(deps, tracker) : null
  // Same tick as the last taint check; from here script and value reads are refused on this page.
  markBrowserPasswordAgentFilled(guest.id)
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
  if (reply && browserPasswordAgentFillWroteNoPassword(reply.outcome)) {
    clearBrowserPasswordAgentFilled(guest.id)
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
    outcome === 'deadline' || outcome === 'abandoned' ? false : await probeChallenge(deps, guest)
  return browserPasswordAgentResultForVerdict(outcome, challenge, entry.id)
}
