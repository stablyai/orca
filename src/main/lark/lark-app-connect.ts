// Saving a Feishu/Lark app's credentials, probing them, and linking the bot to them.
import type {
  ConnectorLarkAppStatus,
  LarkGroupMode,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import { larkGroupMode } from '../../shared/connector-bot-lark-contract'
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential, LarkAppCredentialInput } from './lark-credential-store'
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
    ...(state.appEnabled !== undefined ? { appEnabled: state.appEnabled } : {}),
    wsState: state.wsState,
    ...(state.wsFailureReason ? { wsFailureReason: state.wsFailureReason } : {}),
    ...(state.pairingCode ? { pairingCode: state.pairingCode } : {}),
    ...(state.lastInboundMessageAt !== undefined
      ? { lastInboundMessageAt: state.lastInboundMessageAt }
      : {})
  }
}

/** Only the installation that was read may be rewritten; a new app may not overwrite a raced create. */
function sameInstallationGuard(
  input: { botId: string; region: LarkRegion },
  existing: LarkAppCredential | null
): (candidate: LarkAppCredential | null) => boolean {
  if (!existing) {
    return (candidate) => candidate === null
  }
  return (candidate) =>
    candidate !== null &&
    candidate.installationId === existing.installationId &&
    candidate.botId === input.botId &&
    candidate.region === input.region
}

/**
 * A pairing written while this save was in flight is newer than the snapshot and the creator lookup
 * taken before it, so it wins unless the caller named an owner itself (recovery).
 */
function mergePairedOwner(
  input: LarkAppCredentialInput,
  explicitOwner: string | undefined,
  current: LarkAppCredential | null
): LarkAppCredentialInput {
  if (explicitOwner || !current?.ownerOpenId) {
    return input
  }
  return {
    ...input,
    ownerOpenId: current.ownerOpenId,
    ownerName: current.ownerName,
    tenantName: input.tenantName ?? current.tenantName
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
  /** The record changed under us; nothing was stored, linked or reconnected. */
  | { status: 'stale'; reason: 'removed' | 'replaced' }
  | {
      status: 'connected' | 'pending_admin' | 'pending_enable' | 'pairing_needed'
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
  const existingOwner = sameInstallation ? existing?.ownerOpenId : undefined
  const ownerOpenId =
    input.ownerOpenId ??
    existingOwner ??
    (await client.getApplicationCreator(input.appId))?.creatorId
  const tenantName = input.tenantName ?? (sameInstallation ? existing?.tenantName : undefined)
  const ownerName =
    input.ownerName ??
    (sameInstallation && ownerOpenId && existing?.ownerOpenId === ownerOpenId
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
    ...(probe.appEnabled !== undefined ? { appEnabled: probe.appEnabled } : {})
  }
  if (!initialHost && !recovery) {
    throw new Error('lark_off')
  }
  // Cancellation is checked before each credential write; once this call's
  // credentials are stored, finish linking so they cannot be left orphaned.
  signal?.throwIfAborted()
  const host = initialHost ?? (await recovery!.overwriteAndStart(credInput))
  let saved: LarkAppCredential
  if (initialHost) {
    // The identity check and the final owner choice run inside the write lock: a record removed,
    // re-added for another agent or reinstalled while the probe ran is not ours to overwrite, and a
    // pairing that landed after the creator lookup wins over it.
    const written = await initialHost.credentialStore.saveAppGuarded(credInput, {
      expect: sameInstallationGuard(input, sameInstallation ? existing : null),
      merge: (current) => mergePairedOwner(credInput, input.ownerOpenId, current)
    })
    if (!written) {
      const current = await initialHost.credentialStore.getApp(input.appId)
      return { status: 'stale', reason: current ? 'replaced' : 'removed' }
    }
    saved = written
  } else {
    const stored = await host.credentialStore.getApp(input.appId)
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
      stored.appEnabled === credInput.appEnabled
    if (!storedMatches) {
      // A concurrent recovery can return its ready host without writing these credentials.
      signal?.throwIfAborted()
    }
    saved = storedMatches ? stored : await host.credentialStore.saveApp(credInput)
  }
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
  const pairingCode = !saved.ownerOpenId ? host.router.ensurePairingCode(saved.appId) : undefined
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
