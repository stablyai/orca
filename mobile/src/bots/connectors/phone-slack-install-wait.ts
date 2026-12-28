// Waiting for Slack's page on the phone: the reads that follow it, and when its link ends.
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import type {
  SlackAddingStep,
  SlackAdminStep,
  SlackOrcaStep
} from '../../../../src/shared/bots/slack-orca-setup'
import type { ConnectorBotSlackAppResponse } from '../../../../src/shared/connector-bot-slack-contract'

export type InstallLink = { authorizeUrl: string; expiresAt: number | null }

export type PhoneSlackSetupStep =
  | { kind: 'checking' }
  /** Workspaces the host's other bots are in, beside Connect another workspace, as the desktop asks. */
  | { kind: 'pick'; teamIds: readonly string[] }
  /** `ownApproval`: Orca is allowed there, yet Slack wants this bot approved by itself. */
  | { kind: 'prepare'; teamId: string; update: boolean; ownApproval?: true }
  /** `teamId`: the workspace whose token lapsed. `unsure`: Slack refused, yet this bot's app was never
   *  made there, so no token may ever have been saved. */
  | {
      kind: 'token'
      reconnect: boolean
      error: string | null
      teamId?: string
      unsure?: true
      only?: true
    }
  | { kind: 'setting-up' }
  | SlackAddingStep
  | SlackOrcaStep
  | SlackAdminStep
  /** The app is made; `opened` once Slack's page was opened, so the install is watched for. */
  | { kind: 'ready'; teamId: string; link: InstallLink; opened: boolean }
  | { kind: 'expired'; teamId: string }
  /** Slack says a Slack user other than the token's approved the link. */
  | { kind: 'other-user'; teamId: string }
  | { kind: 'uncertain'; teamId: string }
  | { kind: 'installed'; teamId: string }
  /** `detail`: Slack's own reason for a refusal. */
  | { kind: 'failed'; code: string; detail?: string; teamId?: string }

export const installLink = (app: ConnectorBotSlackAppResponse): InstallLink => ({
  authorizeUrl: app.authorizeUrl,
  expiresAt: app.expiresAt ?? null
})

const INSTALL_POLL_MS = 3_000
const INSTALL_POLL_FOR_MS = 10 * 60_000

/** Reads the bot's Slack every 3 s for 10 minutes, one read at a time so a slow cloud never piles them
 *  up, and on return to the app; returns the stop. */
export function followInstall(refresh: () => Promise<unknown>): () => void {
  const until = Date.now() + INSTALL_POLL_FOR_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const poll = () => {
    timer = setTimeout(() => {
      void refresh().then(() => {
        if (!stopped && Date.now() < until) {
          poll()
        }
      })
    }, INSTALL_POLL_MS)
  }
  poll()
  const foreground = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void refresh()
    }
  })
  return () => {
    stopped = true
    clearTimeout(timer)
    foreground.remove()
  }
}

/** Whether `expiresAt` has passed, flipping when it does. */
export function useLinkExpired(expiresAt: number | null): boolean {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (expiresAt === null) {
      return
    }
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [expiresAt])
  return expiresAt !== null && now >= expiresAt
}
