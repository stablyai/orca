/**
 * The one place a person decides whether an agent may use a secret Orca holds (a saved login, an
 * API key, a vaulted CLI, or sealed project secrets). Touch ID where it can prompt, otherwise a
 * native in-app Orca security modal with desktop notification; falls back to OS dialog only when
 * no renderer window is open. One question at a time across every kind of secret.
 */
import crypto from 'node:crypto'
import {
  app,
  BrowserWindow,
  Notification,
  dialog,
  systemPreferences,
  type Event,
  type MessageBoxOptions
} from 'electron'
import type { AgentSecretApprovalRequest } from '../../shared/agent-secrets/agent-secret-approval-types'
import { browserPasswordReauthMethod } from '../browser-passwords/browser-password-reauth'
import type { AgentSecretDecision, AgentSecretPrompt } from './agent-secret-caller'

export const AGENT_SECRET_E2E_APPROVAL_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_APPROVAL'
export const SECRET_APPROVAL_REQUEST_EVENT = 'cliVault:secretApprovalRequest'
export const SECRET_APPROVAL_RESOLVED_EVENT = 'cliVault:secretApprovalResolved'

type PendingApprovalEntry = {
  request: AgentSecretApprovalRequest
  resolve: (decision: AgentSecretDecision) => void
}

const pendingApprovals = new Map<string, PendingApprovalEntry>()

export function listPendingSecretApprovals(): AgentSecretApprovalRequest[] {
  return [...pendingApprovals.values()].map((entry) => entry.request)
}

export function resolvePendingSecretApproval(id: string, allowed: boolean): boolean {
  const entry = pendingApprovals.get(id)
  if (!entry) {
    return false
  }
  pendingApprovals.delete(id)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(SECRET_APPROVAL_RESOLVED_EVENT, { id })
    }
  }
  entry.resolve(allowed ? { allowed: true, via: 'dialog' } : { allowed: false, reason: 'declined' })
  return true
}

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

function notifyDesktopForApproval(request: AgentSecretApprovalRequest): void {
  if (process.env.ORCA_BACKGROUND_LAUNCH === '1' || !Notification.isSupported()) {
    return
  }
  try {
    const notification = new Notification({
      title: request.title,
      body: request.message
    })
    notification.on('click', () => {
      const target = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
      if (target) {
        if (target.isMinimized()) {
          target.restore()
        }
        target.show()
        target.focus()
      }
    })
    notification.show()
  } catch {
    // Ignore notification errors in headless/restricted desktop sessions.
  }
}

async function askWithInAppModal(options: MessageBoxOptions): Promise<AgentSecretDecision> {
  const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed())
  if (windows.length === 0) {
    try {
      const { response } = await dialog.showMessageBox(options)
      return response === 1
        ? { allowed: true, via: 'dialog' }
        : { allowed: false, reason: 'declined' }
    } catch {
      return { allowed: false, reason: 'unavailable' }
    }
  }

  const request: AgentSecretApprovalRequest = {
    id: crypto.randomUUID(),
    title: options.title ?? 'Secret access approval',
    message: options.message ?? 'An agent is requesting access to a protected secret.',
    detail: options.detail ?? '',
    denyLabel: options.buttons?.[0] ?? 'Deny',
    allowLabel: options.buttons?.[1] ?? 'Allow',
    createdAt: Date.now()
  }

  return new Promise<AgentSecretDecision>((resolve) => {
    const cleanupClosedListeners: (() => void)[] = []
    const settle = (decision: AgentSecretDecision): void => {
      for (const off of cleanupClosedListeners.splice(0)) {
        off()
      }
      resolve(decision)
    }
    const onClosed = (): void => {
      const remaining = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
      if (remaining.length === 0 && pendingApprovals.has(request.id)) {
        pendingApprovals.delete(request.id)
        settle({ allowed: false, reason: 'unavailable' })
      }
    }
    const trackWindowClose = (win: BrowserWindow): void => {
      if (win.isDestroyed()) {
        return
      }
      win.once('closed', onClosed)
      cleanupClosedListeners.push(() => {
        if (!win.isDestroyed()) {
          win.removeListener('closed', onClosed)
        }
      })
    }
    pendingApprovals.set(request.id, { request, resolve: settle })
    const onWindowCreated = (_event: Event, win: BrowserWindow): void => {
      trackWindowClose(win)
    }
    app.on('browser-window-created', onWindowCreated)
    cleanupClosedListeners.push(() => {
      app.removeListener('browser-window-created', onWindowCreated)
    })
    for (const win of windows) {
      if (!win.isDestroyed()) {
        trackWindowClose(win)
        win.webContents.send(SECRET_APPROVAL_REQUEST_EVENT, request)
      }
    }
    notifyDesktopForApproval(request)
  })
}

async function decide(prompt: AgentSecretPrompt): Promise<AgentSecretDecision> {
  const e2e = e2eApproval()
  if (e2e) {
    return e2e
  }
  if (prompt.touchIdReason === null) {
    // Why not Touch ID: a finger on the sensor would approve what only the dialog shows.
    return askWithInAppModal(prompt.dialog)
  }
  let method: Awaited<ReturnType<typeof browserPasswordReauthMethod>>
  try {
    method = await browserPasswordReauthMethod()
  } catch {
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
  if (method === 'touch-id-unavailable') {
    return { allowed: false, reason: 'unavailable' }
  }
  return askWithInAppModal(prompt.dialog)
}

let queue: Promise<unknown> = Promise.resolve()

/** Asks a person whether this use may happen now. One question at a time. */
export function decideAgentSecretUse(prompt: AgentSecretPrompt): Promise<AgentSecretDecision> {
  const next = queue.then(() => decide(prompt))
  queue = next.catch(() => undefined)
  return next
}
