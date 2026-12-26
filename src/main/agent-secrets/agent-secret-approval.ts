/**
 * The one place a person decides whether an agent may use a secret Orca holds (a saved login, an
 * API key). Touch ID where it can prompt, otherwise an Orca dialog naming the caller and the secret;
 * a question Touch ID's one line can't hold always gets the dialog.
 * Unlike the Settings reveal, nothing here passes without asking (no Windows/Linux pass-through) and
 * no earlier yes is reused. One question at a time across every kind of secret.
 */
import { BrowserWindow, dialog, systemPreferences, type MessageBoxOptions } from 'electron'
import type { BrowserPasswordReauthMethod } from '#shared/browser/passwords/browser-passwords-types'
import type { AgentSecretDecision, AgentSecretPrompt } from './agent-secret-caller'

export const AGENT_SECRET_E2E_APPROVAL_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_APPROVAL'

function e2eApproval(): AgentSecretDecision | null {
  // Why build-gated: production bundles compile this branch out, so no env var can skip the person.
  if (import.meta.env.MODE !== 'e2e') {
    return null
  }
  const answer = process.env[AGENT_SECRET_E2E_APPROVAL_ENV]
  if (answer === 'allow') {
    return { allowed: true, via: 'e2e' }
  }
  if (answer === 'deny') {
    return { allowed: false, reason: 'declined' }
  }
  return null
}

async function askWithDialog(options: MessageBoxOptions): Promise<AgentSecretDecision> {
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

async function decide(
  prompt: AgentSecretPrompt,
  reauthMethod: () => Promise<BrowserPasswordReauthMethod>
): Promise<AgentSecretDecision> {
  const e2e = e2eApproval()
  if (e2e) {
    return e2e
  }
  if (prompt.touchIdReason === null) {
    // Why not Touch ID: a finger on the sensor would approve what only the dialog shows. A Touch ID
    // lockout doesn't refuse these either, since they never use Touch ID.
    return askWithDialog(prompt.dialog)
  }
  let method: BrowserPasswordReauthMethod
  try {
    method = await reauthMethod()
  } catch {
    // Not knowing how to ask is the same as not being able to: refuse, and say so.
    return { allowed: false, reason: 'unavailable' }
  }
  if (method === 'touch-id') {
    try {
      await systemPreferences.promptTouchID(prompt.touchIdReason)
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
  return askWithDialog(prompt.dialog)
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Asks a person whether this use may happen now. One question at a time. The caller passes
 * browser-password-reauth.ts's check, so this folder needs no import of browser-passwords.
 */
export function decideAgentSecretUse(
  prompt: AgentSecretPrompt,
  reauthMethod: () => Promise<BrowserPasswordReauthMethod>
): Promise<AgentSecretDecision> {
  const next = queue.then(() => decide(prompt, reauthMethod))
  queue = next.catch(() => undefined)
  return next
}
