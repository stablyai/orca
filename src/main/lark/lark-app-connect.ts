// Saving a Feishu/Lark app's credentials, probing them, and linking the bot to them.
import type {
  ConnectorLarkAppStatus,
  LarkGroupMode,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { larkGroupMode } from '../../shared/connector-bot-lark-contract'
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredentialInput } from './lark-credential-store'
import type { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'

export type UpdateBotRecord = (
  botId: string,
  updater: (saved: Bot) => { larkApps: NonNullable<Bot['larkApps']> }
) => Promise<unknown>

export type LarkCredentialRecovery = {
  domainOverride?: string
  overwriteAndStart: (cred: LarkAppCredentialInput) => Promise<LarkHostService>
}

export function toLarkAppStatus(
  state: Awaited<ReturnType<LarkHostService['listAppStates']>>[number]
): ConnectorLarkAppStatus {
  return {
    appId: state.appId,
    region: state.region,
    botId: state.botId,
    ...(state.botName ? { botName: state.botName } : {}),
    ...(state.botOpenId ? { botOpenId: state.botOpenId } : {}),
    ...(state.tenantName ? { tenantName: state.tenantName } : {}),
    ...(state.ownerOpenId ? { ownerOpenId: state.ownerOpenId } : {}),
    ...(state.ownerName ? { ownerName: state.ownerName } : {}),
    ...(state.groupMsgStatus ? { groupMsgStatus: state.groupMsgStatus } : {}),
    ...(state.groupMode ? { groupMode: state.groupMode } : {}),
    ...(state.activationPending ? { activationPending: true } : {}),
    wsState: state.wsState,
    ...(state.wsFailureReason ? { wsFailureReason: state.wsFailureReason } : {}),
    ...(state.pairingCode ? { pairingCode: state.pairingCode } : {}),
    ...(state.lastInboundMessageAt !== undefined
      ? { lastInboundMessageAt: state.lastInboundMessageAt }
      : {})
  }
}

export async function saveAndConnectLarkApp(
  initialHost: LarkHostService | null,
  updateBotRecord: UpdateBotRecord,
  input: {
    botId: string
    appId: string
    appSecret: string
    region: LarkRegion
    groupMode?: LarkGroupMode
    ownerOpenId?: string
    ownerName?: string
    tenantName?: string
    replaceAppId?: string
  },
  recovery?: LarkCredentialRecovery,
  signal?: AbortSignal
): Promise<
  | { status: 'auth_error'; error: string }
  | {
      status: 'connected' | 'pending_admin' | 'pairing_needed'
      app: ConnectorLarkAppStatus
      pairingCode?: string
    }
> {
  // Secret rotation updates the existing app in place; changing the App ID requires Remove + Add.
  if (input.replaceAppId && input.replaceAppId !== input.appId) {
    throw new Error('app_id_mismatch')
  }
  const baseUrl = initialHost?.domainOverride ?? recovery?.domainOverride
  const client = new LarkRestClient({
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region,
    ...(baseUrl ? { baseUrl } : {})
  })
  const existing = initialHost ? await initialHost.credentialStore.getApp(input.appId) : null
  const sameApp = (candidate: typeof existing): candidate is NonNullable<typeof existing> =>
    Boolean(candidate && candidate.botId === input.botId && candidate.region === input.region)
  const sameInstallation = sameApp(existing)
  // Re-saving an app keeps the mode it was set up with unless setup picked a new one.
  const groupMode = larkGroupMode(
    input.groupMode ?? (sameInstallation ? existing?.groupMode : undefined)
  )
  const probe = await client.probeAccess({ groupMode })
  if (probe.status === 'auth_error') {
    return { status: 'auth_error', error: 'invalid_credentials' }
  }
  // Pairing can complete while the probe runs, and this save replaces the whole record: read the
  // owners the store learned instead of resurrecting the snapshot taken before the probe.
  const latest = initialHost ? await initialHost.credentialStore.getApp(input.appId) : null
  const latestApp = sameApp(latest) ? latest : null
  const storedOwner =
    latestApp?.ownerOpenId ?? (sameInstallation ? existing?.ownerOpenId : undefined)
  const ownerOpenId =
    input.ownerOpenId ?? storedOwner ?? (await client.getApplicationCreator(input.appId))?.creatorId
  const tenantName =
    input.tenantName ??
    latestApp?.tenantName ??
    (sameInstallation ? existing?.tenantName : undefined)
  const ownerName =
    input.ownerName ??
    (ownerOpenId && latestApp?.ownerOpenId === ownerOpenId
      ? latestApp.ownerName
      : sameInstallation && ownerOpenId && existing?.ownerOpenId === ownerOpenId
        ? existing.ownerName
        : undefined)
  const credInput: LarkAppCredentialInput = {
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region,
    botId: input.botId,
    ownerOpenId,
    ownerName,
    tenantName,
    botOpenId: probe.botOpenId,
    botName: probe.botName,
    groupMsgStatus: probe.groupMsgStatus,
    groupMode,
    ...(probe.activationPending ? { activationPending: true } : {})
  }
  if (!initialHost && !recovery) {
    throw new Error('lark_off')
  }
  // Cancellation is checked before each credential write; once this call's
  // credentials are stored, finish linking so they cannot be left orphaned.
  signal?.throwIfAborted()
  const host = initialHost ?? (await recovery!.overwriteAndStart(credInput))
  const stored = initialHost ? null : await host.credentialStore.getApp(input.appId)
  const storedMatches =
    stored &&
    stored.appSecret === credInput.appSecret &&
    stored.region === credInput.region &&
    stored.botId === credInput.botId &&
    stored.ownerOpenId === credInput.ownerOpenId &&
    stored.ownerName === credInput.ownerName &&
    stored.tenantName === credInput.tenantName &&
    stored.botOpenId === credInput.botOpenId &&
    stored.botName === credInput.botName &&
    stored.groupMsgStatus === credInput.groupMsgStatus &&
    stored.groupMode === credInput.groupMode &&
    stored.activationPending === credInput.activationPending
  if (!storedMatches) {
    // A concurrent recovery can return its ready host without writing these credentials.
    signal?.throwIfAborted()
  }
  const saved = storedMatches ? stored : await host.credentialStore.saveApp(credInput)
  await updateBotRecord(input.botId, (existing) => ({
    larkApps: [
      ...(existing.larkApps ?? []).filter((entry) => entry.appId !== saved.appId),
      {
        appId: saved.appId,
        region: saved.region,
        ...(saved.botName ? { botName: saved.botName } : {}),
        ...(saved.tenantName ? { tenantName: saved.tenantName } : {}),
        ...(saved.ownerOpenId ? { ownerOpenId: saved.ownerOpenId } : {}),
        ...(saved.ownerName ? { ownerName: saved.ownerName } : {})
      }
    ]
  }))
  await host.connectAppWithRetry(saved)
  const pairingCode = !ownerOpenId ? host.router.ensurePairingCode(saved.appId) : undefined
  const states = await host.listAppStates(input.botId)
  const app = toLarkAppStatus(
    states.find((s) => s.appId === saved.appId) ?? {
      ...saved,
      wsState: host.wsManager.getConnectionState(saved.appId),
      wsHistory: [],
      apiErrors: [],
      ...(pairingCode ? { pairingCode } : {})
    }
  )
  return pairingCode
    ? { status: 'pairing_needed', app, pairingCode }
    : { status: probe.status, app }
}
