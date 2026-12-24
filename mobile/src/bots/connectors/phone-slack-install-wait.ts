// Waiting for Slack's page on the phone: the reads that follow it, and when its link ends.
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import type { ConnectorBotSlackAppResponse } from '../../../../src/shared/connector-bot-slack-contract'

export type InstallLink = { authorizeUrl: string; expiresAt: number | null }

export const installLink = (app: ConnectorBotSlackAppResponse): InstallLink => ({
  authorizeUrl: app.authorizeUrl,
  expiresAt: app.expiresAt ?? null
})

export const phoneVisible = (): boolean => AppState.currentState === 'active'
/** Also after iOS only covered the app, which never puts it in the background. */
export function onPhoneReturn(returned: () => void): () => void {
  const change = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      returned()
    }
  })
  return () => change.remove()
}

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
  const stopReturns = onPhoneReturn(() => void refresh())
  return () => {
    stopped = true
    clearTimeout(timer)
    stopReturns()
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
