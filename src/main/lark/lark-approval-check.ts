// The explicit "Check again" approval probe. It answers for the record it read: a concurrent setup
// save mints a new installation (and possibly another agent), so a stale result must not overwrite it.
import type {
  ConnectorLarkCheckApprovalResult,
  ConnectorLarkResult
} from '../../shared/connector-bot-lark-contract'
import { larkProbeMetadata } from './lark-access-probe'
import type { LarkAppCredential } from './lark-credential-store'
import { LarkRestClient } from './lark-rest-client'

type LarkApprovalCheckDeps = {
  getApp: (appId: string) => Promise<LarkAppCredential | null>
  getRestClient: (appId: string) => LarkRestClient | null
  domainOverride?: string
  updateAppMetadata: (
    appId: string,
    patch: Partial<Omit<LarkAppCredential, 'appId' | 'appSecret' | 'installationId'>>,
    expected?: (existing: LarkAppCredential) => boolean
  ) => Promise<LarkAppCredential | null>
  /** Called only after the probe landed on the installation it read. */
  onBotName?: (botId: string, appId: string, botName: string) => Promise<void>
}

function statusOf(cred: LarkAppCredential | null): ConnectorLarkCheckApprovalResult {
  return {
    status:
      cred?.appEnabled === false
        ? 'pending_enable'
        : cred?.groupMsgStatus === 'pending_admin'
          ? 'pending_admin'
          : 'connected',
    groupMsgStatus: cred?.groupMsgStatus ?? 'unknown',
    ...(cred?.appEnabled !== undefined ? { appEnabled: cred.appEnabled } : {})
  }
}

export async function checkLarkApprovalNow(
  deps: LarkApprovalCheckDeps,
  appId: string
): Promise<ConnectorLarkResult<ConnectorLarkCheckApprovalResult>> {
  const cred = await deps.getApp(appId)
  if (!cred) {
    return { ok: false, error: 'app_not_found' }
  }
  const client =
    deps.getRestClient(appId) ??
    new LarkRestClient({
      appId: cred.appId,
      appSecret: cred.appSecret,
      region: cred.region,
      ...(deps.domainOverride ? { baseUrl: deps.domainOverride } : {})
    })
  const probe = await client.probeAccess({ groupMode: cred.groupMode })
  const result: ConnectorLarkCheckApprovalResult = {
    status: probe.status,
    groupMsgStatus: probe.groupMsgStatus,
    ...(probe.appEnabled !== undefined ? { appEnabled: probe.appEnabled } : {})
  }
  if (probe.status === 'auth_error') {
    return { ok: true, value: result }
  }
  const updated = await deps.updateAppMetadata(
    appId,
    larkProbeMetadata(probe),
    (existing) => existing.installationId === cred.installationId && existing.botId === cred.botId
  )
  if (!updated) {
    // Someone saved this App ID again while the probe ran; report what that record says.
    return { ok: true, value: statusOf(await deps.getApp(appId)) }
  }
  const nextBotName = probe.botName ?? cred.botName
  if (nextBotName && deps.onBotName) {
    await deps.onBotName(cred.botId, appId, nextBotName).catch(() => undefined)
  }
  return { ok: true, value: result }
}
