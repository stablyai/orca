// A new manual app reads "pending admin approval" until its version is released, and nothing probed
// again afterwards: an answered message is when the saved status is read once more.
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'
import type { LarkRestClient } from './lark-rest-client'

const RECHECK_EVERY_MS = 10 * 60_000
const lastCheckedAt = new Map<string, number>()
// The caller's credential is a cached copy, so a cleared status is remembered here.
const cleared = new Set<string>()

export async function recheckLarkApproval(
  host: {
    credentialStore: LarkCredentialStore
    getRestClient: (appId: string) => LarkRestClient | null
  },
  app: LarkAppCredential,
  now: number = Date.now()
): Promise<void> {
  const { appId } = app
  const last = lastCheckedAt.get(appId)
  if (app.groupMsgStatus !== 'pending_admin' || cleared.has(appId)) {
    return
  }
  if (last !== undefined && now - last < RECHECK_EVERY_MS) {
    return
  }
  lastCheckedAt.set(appId, now)
  try {
    const probe = await host.getRestClient(appId)?.probeAccess()
    if (probe && probe.status !== 'auth_error' && probe.groupMsgStatus !== 'pending_admin') {
      await host.credentialStore.updateApp(appId, { groupMsgStatus: probe.groupMsgStatus })
      cleared.add(appId)
    }
  } catch {
    // Left as it was; the next answered message after the interval tries again.
  }
}
