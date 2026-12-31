// Host-side setup & approval helpers for Feishu/Lark RPC methods (local and paired servers).
import { randomUUID } from 'node:crypto'
import { larkServerBaseUrl } from '#shared/connector-bot-lark-contract'
import type {
  ConnectorLarkAppStatus,
  ConnectorLarkQrPollResult,
  ConnectorLarkQrStartResult,
  ConnectorLarkResult,
  LarkRegion
} from '../../shared/connector-bot-lark-contract'
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredentialInput } from './lark-credential-store'
import type { LarkHostService } from './lark-host-service'
import {
  beginLarkRegistration,
  pollLarkRegistration,
  type LarkRegistrationSession
} from './lark-register-client'
import { larkEndpointSettingFailure } from './lark-probe-error'
import { LarkRestClient } from './lark-rest-client'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

type UpdateBotRecord = (
  botId: string,
  updater: (saved: Bot) => { larkApps: NonNullable<Bot['larkApps']> }
) => Promise<unknown>
type QrPollResult = ConnectorLarkResult<ConnectorLarkQrPollResult>

type PendingQrEntry = {
  botId: string
  session: LarkRegistrationSession
  controller: AbortController
  inFlight?: Promise<QrPollResult>
  completed?: {
    clientId: string
    clientSecret: string
    region: LarkRegion
    ownerOpenId?: string
    ownerName?: string
    tenantName?: string
  }
}

const qrSessions = new Map<string, PendingQrEntry>()

export const larkQrBotId = (sessionId: string): string | undefined =>
  qrSessions.get(sessionId)?.botId

function sweepExpiredQrSessions(now: number = Date.now()): void {
  for (const [id, entry] of qrSessions) {
    if (!entry.completed && now >= entry.session.expiresAt) {
      cancelLarkQrSession(id)
    }
  }
}

export async function startLarkQrSession(
  bot: Pick<Bot, 'id' | 'name'>,
  region: LarkRegion,
  host?: { domainOverride?: string } | null
): Promise<ConnectorLarkResult<ConnectorLarkQrStartResult>> {
  sweepExpiredQrSessions()
  // Only the save after the scan uses these endpoints: check now, before registration creates an app.
  const misconfigured = larkEndpointSettingFailure(region, host?.domainOverride)
  if (misconfigured) {
    return misconfigured
  }
  try {
    const session = await beginLarkRegistration({ region, botName: bot.name })
    const sessionId = randomUUID()
    qrSessions.set(sessionId, { botId: bot.id, session, controller: new AbortController() })
    const expiresInSec = Math.max(1, Math.round((session.expiresAt - Date.now()) / 1_000))
    return {
      ok: true,
      value: {
        sessionId,
        verificationUriComplete: session.verificationUriComplete,
        intervalSec: session.intervalSec,
        expiresAt: session.expiresAt,
        expiresInSec,
        region: session.region
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'registration_failed' }
  }
}

export type LarkCredentialRecovery = {
  domainOverride?: string
  overwriteAndStart: (cred: LarkAppCredentialInput) => Promise<LarkHostService>
}

export async function pollLarkQrSession(
  host: LarkHostService | null,
  updateBotRecord: UpdateBotRecord,
  sessionId: string,
  recovery?: LarkCredentialRecovery
): Promise<QrPollResult> {
  const pending = qrSessions.get(sessionId)
  if (!pending) {
    return { ok: true, value: { status: 'expired' } }
  }
  // A retried RPC can overlap the original poll, including while it saves credentials.
  pending.inFlight ??= pollQrOnce(host, updateBotRecord, sessionId, pending, recovery).finally(
    () => {
      delete pending.inFlight
    }
  )
  return pending.inFlight
}

async function pollQrOnce(
  host: LarkHostService | null,
  updateBotRecord: UpdateBotRecord,
  sessionId: string,
  pending: PendingQrEntry,
  recovery?: LarkCredentialRecovery
): Promise<QrPollResult> {
  const { signal } = pending.controller
  let completed = pending.completed
  if (!completed) {
    let polled = await pollLarkRegistration(pending.session)
    if (polled.status === 'domain_switched' && !signal.aborted) {
      pending.session = { ...pending.session, region: polled.region, pollRegion: polled.region }
      const onLark = await pollLarkRegistration(pending.session)
      polled =
        onLark.status === 'pending'
          ? { ...polled, nextIntervalSec: onLark.nextIntervalSec }
          : onLark
    }
    if (signal.aborted) {
      return { ok: true, value: { status: 'expired' } }
    }
    if (polled.status === 'domain_switched') {
      return { ok: true, value: polled }
    }
    if (polled.status === 'pending') {
      return { ok: true, value: polled }
    }
    if (polled.status !== 'completed') {
      qrSessions.delete(sessionId)
      return { ok: true, value: polled }
    }
    const { clientId, clientSecret, region, ownerOpenId, ownerName, tenantName } = polled
    completed = { clientId, clientSecret, region, ownerOpenId, ownerName, tenantName }
    pending.completed = completed
  }
  try {
    const { clientId: appId, clientSecret: appSecret, ...meta } = completed
    const res = await saveAndConnectLarkApp(
      host,
      updateBotRecord,
      { botId: pending.botId, appId, appSecret, ...meta },
      recovery,
      signal
    )
    if (res.status !== 'auth_error') {
      qrSessions.delete(sessionId)
    }
    return res.status === 'auth_error'
      ? { ok: true, value: { status: 'error', error: res.error } }
      : {
          ok: true,
          value: {
            status: res.status === 'pairing_needed' ? 'connected' : res.status,
            app: res.app
          }
        }
  } catch (error) {
    if (signal.aborted && error === signal.reason) {
      return { ok: true, value: { status: 'expired' } }
    }
    return { ok: false, error: error instanceof Error ? error.message : 'connect_failed' }
  }
}

export function cancelLarkQrSession(sessionId: string): void {
  qrSessions.get(sessionId)?.controller.abort()
  qrSessions.delete(sessionId)
}

type AppAdds<Field extends keyof ConnectorLarkAppStatus> = AddedReplyField<
  ConnectorLarkAppStatus,
  Field
>

export function toLarkAppStatus(
  state: Awaited<ReturnType<LarkHostService['listAppStates']>>[number]
): ConnectorLarkAppStatus {
  return {
    appId: state.appId,
    region: state.region,
    botId: state.botId,
    ...(state.botName ? ({ botName: state.botName } satisfies AppAdds<'botName'>) : {}),
    ...(state.botOpenId ? ({ botOpenId: state.botOpenId } satisfies AppAdds<'botOpenId'>) : {}),
    ...(state.tenantName ? ({ tenantName: state.tenantName } satisfies AppAdds<'tenantName'>) : {}),
    ...(state.ownerOpenId
      ? ({ ownerOpenId: state.ownerOpenId } satisfies AppAdds<'ownerOpenId'>)
      : {}),
    ...(state.ownerName ? ({ ownerName: state.ownerName } satisfies AppAdds<'ownerName'>) : {}),
    ...(state.groupMsgStatus
      ? ({ groupMsgStatus: state.groupMsgStatus } satisfies AppAdds<'groupMsgStatus'>)
      : {}),
    ...(state.appEnabled !== undefined
      ? ({ appEnabled: state.appEnabled } satisfies AppAdds<'appEnabled'>)
      : {}),
    ...(state.canSendReplies !== undefined
      ? ({ canSendReplies: state.canSendReplies } satisfies AppAdds<'canSendReplies'>)
      : {}),
    ...(state.overQuota ? ({ overQuota: true } satisfies AppAdds<'overQuota'>) : {}),
    ...(state.serverAddress
      ? ({ serverAddress: state.serverAddress } satisfies AppAdds<'serverAddress'>)
      : {}),
    wsState: state.wsState,
    ...(state.wsFailureReason
      ? ({ wsFailureReason: state.wsFailureReason } satisfies AppAdds<'wsFailureReason'>)
      : {}),
    ...(state.wsFailureDetail
      ? ({ wsFailureDetail: state.wsFailureDetail } satisfies AppAdds<'wsFailureDetail'>)
      : {}),
    ...(state.pairingCode
      ? ({ pairingCode: state.pairingCode } satisfies AppAdds<'pairingCode'>)
      : {}),
    ...(state.lastInboundMessageAt !== undefined &&
      ({
        lastInboundMessageAt: state.lastInboundMessageAt
      } satisfies AppAdds<'lastInboundMessageAt'>))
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
    serverAddress?: string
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
      status: 'connected' | 'pending_admin' | 'pending_enable' | 'pairing_needed'
      app: ConnectorLarkAppStatus
      pairingCode?: string
    }
> {
  // Secret rotation updates the existing app in place; changing the App ID requires Remove + Add.
  if (input.replaceAppId && input.replaceAppId !== input.appId) {
    throw new Error('app_id_mismatch')
  }
  const existing = initialHost ? await initialHost.credentialStore.getApp(input.appId) : null
  // An app saved with an address never falls back to the public server.
  const serverAddress = input.serverAddress ?? existing?.serverAddress
  const sameInstallation =
    existing?.botId === input.botId &&
    existing.region === input.region &&
    existing.serverAddress === serverAddress
  const baseUrl =
    larkServerBaseUrl(serverAddress) ?? initialHost?.domainOverride ?? recovery?.domainOverride
  const client = new LarkRestClient({
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region,
    ...(baseUrl ? { baseUrl } : {}),
    ownServer: Boolean(serverAddress)
  })
  const probe = await client.probeAccess()
  if (probe.status === 'auth_error') {
    return { status: 'auth_error', error: 'invalid_credentials' }
  }
  const ownerOpenId =
    input.ownerOpenId ??
    (sameInstallation ? existing.ownerOpenId : undefined) ??
    (await client.getApplicationCreator(input.appId))?.creatorId
  const tenantName = input.tenantName ?? (sameInstallation ? existing.tenantName : undefined)
  const ownerName =
    input.ownerName ??
    (sameInstallation && ownerOpenId && existing.ownerOpenId === ownerOpenId
      ? existing.ownerName
      : undefined)
  const credInput: LarkAppCredentialInput = {
    appId: input.appId,
    appSecret: input.appSecret,
    region: input.region,
    serverAddress,
    botId: input.botId,
    ownerOpenId,
    ownerName,
    tenantName,
    botOpenId: probe.botOpenId,
    botName: probe.botName,
    groupMsgStatus: probe.groupMsgStatus,
    ...(sameInstallation && existing?.installationId
      ? { installationId: existing.installationId }
      : {}),
    ...(probe.appEnabled !== undefined && { appEnabled: probe.appEnabled }),
    ...(probe.canSendReplies !== undefined && { canSendReplies: probe.canSendReplies })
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
    stored.serverAddress === credInput.serverAddress &&
    stored.botId === credInput.botId &&
    stored.ownerOpenId === credInput.ownerOpenId &&
    stored.ownerName === credInput.ownerName &&
    stored.tenantName === credInput.tenantName &&
    stored.botOpenId === credInput.botOpenId &&
    stored.botName === credInput.botName &&
    stored.groupMsgStatus === credInput.groupMsgStatus &&
    stored.appEnabled === credInput.appEnabled &&
    stored.canSendReplies === credInput.canSendReplies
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
