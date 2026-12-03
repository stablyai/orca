/**
 * The one place that decides whether a caller may fill a saved login into a browser tab.
 *
 * Today the answer always comes from a person, every time: Touch ID where it can prompt, otherwise
 * an Orca dialog naming the caller, site and account. Unlike the Settings reveal, nothing here
 * passes without asking (no Windows/Linux pass-through) and no earlier yes is reused.
 */
import { BrowserWindow, dialog, systemPreferences, type MessageBoxOptions } from 'electron'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { browserPasswordReauthMethod } from './browser-password-reauth'

export type BrowserPasswordAgentUse = {
  caller: RpcCallerIdentity | undefined
  /** Display only: the chat the CLI says it acts for. Never used to allow anything. */
  agentSessionId: string | undefined
  origin: string
  username: string
  entryId: string
}

export type BrowserPasswordAgentDecision =
  | { allowed: true; via: 'touch-id' | 'dialog' | 'e2e' }
  | { allowed: false; reason: 'declined' | 'unavailable' }

/** Names the caller for a person deciding; the claimed chat id is shown, never trusted. */
export function describeBrowserPasswordAgentCaller(
  caller: RpcCallerIdentity | undefined,
  agentSessionId: string | undefined
): string {
  switch (caller?.kind) {
    case 'local-cli':
      return agentSessionId
        ? `An agent using the Orca CLI on this computer (chat ${agentSessionId})`
        : 'An agent using the Orca CLI on this computer'
    case 'paired-device':
      return caller.agent
        ? `An agent on paired device ${caller.deviceId}`
        : `Paired device ${caller.deviceId}`
    case 'desktop':
      return 'An Orca window'
    case undefined:
      return 'An unidentified caller'
  }
}

function e2eApproval(): BrowserPasswordAgentDecision | null {
  // Why build-gated: production bundles compile this branch out, so no env var can skip the person.
  if (import.meta.env.MODE !== 'e2e') {
    return null
  }
  const answer = process.env.ORCA_E2E_BROWSER_PASSWORD_AGENT_APPROVAL
  if (answer === 'allow') {
    return { allowed: true, via: 'e2e' }
  }
  if (answer === 'deny') {
    return { allowed: false, reason: 'declined' }
  }
  return null
}

export function browserPasswordAgentDialogOptions(use: BrowserPasswordAgentUse): MessageBoxOptions {
  return {
    type: 'warning',
    buttons: ['Cancel', 'Allow'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Use a saved password?',
    message: 'Allow sign-in with a saved password?',
    detail: [
      `Who: ${describeBrowserPasswordAgentCaller(use.caller, use.agentSessionId)}`,
      `Site: ${use.origin}`,
      `Account: ${use.username || '(no username)'}`,
      '',
      'Orca fills the password into that browser tab. The agent never sees it.'
    ].join('\n')
  }
}

async function askWithDialog(use: BrowserPasswordAgentUse): Promise<BrowserPasswordAgentDecision> {
  const options = browserPasswordAgentDialogOptions(use)
  const parent = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed())
  try {
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)
    return response === 1
      ? { allowed: true, via: 'dialog' }
      : { allowed: false, reason: 'declined' }
  } catch {
    return { allowed: false, reason: 'unavailable' }
  }
}

async function decide(use: BrowserPasswordAgentUse): Promise<BrowserPasswordAgentDecision> {
  const e2e = e2eApproval()
  if (e2e) {
    return e2e
  }
  const method = await browserPasswordReauthMethod()
  if (method === 'touch-id') {
    const who = describeBrowserPasswordAgentCaller(use.caller, use.agentSessionId)
    try {
      // macOS shows this after "Orca is trying to"; the caller, site and account must all be in it.
      await systemPreferences.promptTouchID(
        `let ${who.charAt(0).toLowerCase()}${who.slice(1)} sign in to ${use.origin} as ${use.username || 'a saved account'}`
      )
      return { allowed: true, via: 'touch-id' }
    } catch {
      return { allowed: false, reason: 'declined' }
    }
  }
  // Why refuse: Touch ID is set up but locked out or unreachable; a plain dialog would get around
  // the lockout that asks for the Mac password instead.
  if (method === 'touch-id-unavailable') {
    return { allowed: false, reason: 'unavailable' }
  }
  return askWithDialog(use)
}

let queue: Promise<unknown> = Promise.resolve()

/** Asks a person whether this caller may use this saved login now. One question at a time. */
export function decideBrowserPasswordAgentUse(
  use: BrowserPasswordAgentUse
): Promise<BrowserPasswordAgentDecision> {
  const next = queue.then(() => decide(use))
  queue = next.catch(() => undefined)
  return next
}
