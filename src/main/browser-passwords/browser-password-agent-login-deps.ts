/**
 * What browser-password-agent-login.ts reaches outside itself for, and the live wiring. Tests pass
 * their own.
 */
import type { WebContents } from 'electron'
import type { BrowserPasswordAgentAuditRecord } from '../../shared/browser/passwords/browser-password-agent-access'
import {
  decideBrowserPasswordAgentUse,
  type BrowserPasswordAgentDecision,
  type BrowserPasswordAgentUse
} from './browser-password-agent-approval'
import { browserPasswordAgentAuditLog } from './browser-password-agent-audit-log'
import {
  browserPasswordAgentGuest,
  requestBrowserPasswordAgentReply
} from './browser-password-agent-guests'
import type {
  BrowserPasswordAgentGuestRequest,
  BrowserPasswordAgentWait
} from './browser-password-agent-login-verdict'
import type { BrowserPasswordLoginTracker } from './browser-password-login-tracker'
import type { BrowserPasswordStore } from './browser-password-store'
import { browserPasswordVaultForGuest } from './browser-password-vault-access'

export type AgentLoginGuest = {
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
  /** True once the line is on disk; a fill waits for its `started` line to be. */
  audit: (record: BrowserPasswordAgentAuditRecord) => Promise<boolean>
}

export const defaultBrowserPasswordAgentLoginDeps: BrowserPasswordAgentLoginDeps = {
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
