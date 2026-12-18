// A new manual app reads "pending admin approval" until its version is released; pairing and
// answered messages probe again and refresh the cached state when approval clears.
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRestClient } from './lark-rest-client'

const RECHECK_EVERY_MS = 10 * 60_000

export function hasLarkAppIdentityChanged(
  previous: LarkAppCredential | undefined,
  next: LarkAppCredential
): boolean {
  return (
    !previous ||
    previous.appSecret !== next.appSecret ||
    previous.region !== next.region ||
    previous.botId !== next.botId ||
    previous.installationId !== next.installationId ||
    previous.ownerOpenId !== next.ownerOpenId
  )
}

export async function recheckLarkApproval(
  host: {
    getRestClient: (appId: string) => LarkRestClient | null
    updateAppMetadata: (
      appId: string,
      patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
      expected?: (existing: LarkAppCredential) => boolean
    ) => Promise<LarkAppCredential | null>
  },
  app: LarkAppCredential,
  options: { lastCheckedAt: Map<string, number>; now?: number }
): Promise<void> {
  const { appId } = app
  if (app.groupMsgStatus !== 'pending_admin' && app.appEnabled !== false) {
    return
  }
  const now = options.now ?? Date.now()
  const last = options.lastCheckedAt.get(appId)
  if (last !== undefined && now - last < RECHECK_EVERY_MS) {
    return
  }
  options.lastCheckedAt.set(appId, now)
  try {
    const probe = await host.getRestClient(appId)?.probeAccess()
    const changed =
      probe &&
      probe.status !== 'auth_error' &&
      probe.groupMsgStatus !== 'unknown' &&
      (probe.groupMsgStatus !== app.groupMsgStatus ||
        (probe.appEnabled !== undefined && probe.appEnabled !== app.appEnabled))
    if (changed && host.getRestClient(appId)) {
      await host.updateAppMetadata(
        appId,
        {
          groupMsgStatus: probe.groupMsgStatus,
          ...(probe.appEnabled !== undefined ? { appEnabled: probe.appEnabled } : {}),
          ...(probe.botOpenId ? { botOpenId: probe.botOpenId } : {}),
          ...(probe.botName ? { botName: probe.botName } : {})
        },
        (existing) =>
          existing.installationId === app.installationId &&
          existing.botId === app.botId &&
          existing.updatedAt === app.updatedAt &&
          existing.groupMsgStatus === app.groupMsgStatus &&
          existing.appEnabled === app.appEnabled
      )
    }
  } catch {
    // Left as it was; the next answered message after the interval tries again.
  }
}
