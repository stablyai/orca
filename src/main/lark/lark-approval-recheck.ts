// A new manual app reads "pending admin approval" until its version is released; pairing and
// answered messages probe again and refresh the cached state when approval clears.
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRestClient } from './lark-rest-client'

const RECHECK_EVERY_MS = 10 * 60_000

export async function recheckLarkApproval(
  host: {
    getRestClient: (appId: string) => LarkRestClient | null
    updateAppMetadata: (
      appId: string,
      patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret'>>
    ) => Promise<LarkAppCredential | null>
  },
  app: LarkAppCredential,
  options: { lastCheckedAt: Map<string, number>; now?: number; force?: boolean }
): Promise<void> {
  const { appId } = app
  if (!options.force && app.groupMsgStatus !== 'pending_admin') {
    return
  }
  const now = options.now ?? Date.now()
  const last = options.lastCheckedAt.get(appId)
  if (!options.force && last !== undefined && now - last < RECHECK_EVERY_MS) {
    return
  }
  options.lastCheckedAt.set(appId, now)
  try {
    const probe = await host.getRestClient(appId)?.probeAccess()
    if (probe && probe.status !== 'auth_error' && probe.groupMsgStatus !== app.groupMsgStatus) {
      await host.updateAppMetadata(appId, {
        groupMsgStatus: probe.groupMsgStatus,
        ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
        ...(probe.botName ? { botName: probe.botName } : {})
      })
    }
  } catch {
    // Left as it was; the next answered message after the interval tries again.
  }
}
