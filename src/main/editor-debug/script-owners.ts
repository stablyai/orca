import type { WebContents } from 'electron'
import type { startScriptSession } from './script-session'

export type Owned = {
  id: string
  session?: ReturnType<typeof startScriptSession>
  cleanup: () => void
  retiring: boolean
}
export const owners = new Map<WebContents, Owned>()

export async function stop(owned: Owned) {
  owned.retiring = true
  if (owned.session) {
    await owned.session.stop()
  }
  owned.cleanup()
}

export async function stopScriptSessions() {
  const results = await Promise.allSettled([...owners.values()].map(stop))
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
}
