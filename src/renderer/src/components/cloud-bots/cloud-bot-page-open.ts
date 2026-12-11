// Which cloud bot page is open, and on what. One at a time, over the workspace like Bot templates.
import { useSyncExternalStore } from 'react'

export type CloudBotPageView = 'runs' | 'needs-you' | 'settings'

export type CloudBotPageRequest = {
  /** Null for the team's cloud bots list. */
  botId: string | null
  view: CloudBotPageView
  /** A run to show in place of the list. */
  runId?: string
  /** Setup checks started by Create, shown on Settings until they settle. */
  checkId?: string
  /** A Settings section to scroll to (Needs-you `slack_grant_needed` opens the Slack section). */
  section?: 'slack'
  /** Remounts the page when the same bot opens again. */
  key: number
}

let request: CloudBotPageRequest | null = null
let opened = 0
const listeners = new Set<() => void>()

function publish(next: CloudBotPageRequest | null): void {
  request = next
  for (const listener of listeners) {
    listener()
  }
}

export function openCloudBotPage(next: Omit<CloudBotPageRequest, 'key'>): void {
  opened += 1
  publish({ ...next, key: opened })
}

export function closeCloudBotPage(): void {
  publish(null)
}

export function useCloudBotPageRequest(): CloudBotPageRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => request
  )
}
