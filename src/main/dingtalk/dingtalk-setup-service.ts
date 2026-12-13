// Host-side setup for DingTalk RPC methods: QR registration sessions, credential save + connect.
import { randomUUID } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type {
  ConnectorDingTalkAppStatus,
  ConnectorDingTalkConnectResult,
  ConnectorDingTalkQrPollResult,
  ConnectorDingTalkQrStartResult,
  ConnectorDingTalkResult
} from '../../shared/connector-bot-dingtalk-contract'
import type { DingTalkAppCredentialInput } from './dingtalk-credential-store'
import type { DingTalkAppRuntimeState, DingTalkHostService } from './dingtalk-host-service'
import {
  beginDingTalkRegistration,
  pollDingTalkRegistration,
  type DingTalkRegisterOptions,
  type DingTalkRegistrationSession
} from './dingtalk-register-client'
import { DingTalkRestClient } from './dingtalk-rest-client'

type UpdateBotRecord = (
  botId: string,
  updater: (saved: Bot) => { dingtalkApps: NonNullable<Bot['dingtalkApps']> }
) => Promise<unknown>
type QrPollResult = ConnectorDingTalkResult<ConnectorDingTalkQrPollResult>

type PendingQr = {
  botId: string
  session: DingTalkRegistrationSession
  controller: AbortController
  inFlight?: Promise<QrPollResult>
  completed?: { clientId: string; clientSecret: string }
}

const qrSessions = new Map<string, PendingQr>()

function withValue<K extends string>(
  key: K,
  value: string | undefined
): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {}
  if (value) {
    out[key] = value
  }
  return out
}

export type DingTalkCredentialRecovery = {
  domainOverride?: string
  overwriteAndStart: (cred: DingTalkAppCredentialInput) => Promise<DingTalkHostService>
}

export async function startDingTalkQrSession(
  botId: string,
  options?: DingTalkRegisterOptions
): Promise<ConnectorDingTalkResult<ConnectorDingTalkQrStartResult>> {
  for (const [id, entry] of qrSessions) {
    if (!entry.completed && Date.now() >= entry.session.expiresAt) {
      cancelDingTalkQrSession(id)
    }
  }
  try {
    const session = await beginDingTalkRegistration(options)
    const sessionId = randomUUID()
    qrSessions.set(sessionId, { botId, session, controller: new AbortController() })
    return {
      ok: true,
      value: {
        sessionId,
        verificationUriComplete: session.verificationUriComplete,
        intervalSec: session.intervalSec,
        expiresAt: session.expiresAt,
        expiresInSec: Math.max(1, Math.round((session.expiresAt - Date.now()) / 1_000))
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'registration_failed' }
  }
}

export function pollDingTalkQrSession(
  host: DingTalkHostService | null,
  updateBotRecord: UpdateBotRecord,
  sessionId: string,
  recovery?: DingTalkCredentialRecovery,
  options?: DingTalkRegisterOptions
): Promise<QrPollResult> {
  const pending = qrSessions.get(sessionId)
  if (!pending) {
    return Promise.resolve({ ok: true, value: { status: 'expired' } })
  }
  // A retried RPC can overlap the original poll, including while it saves credentials.
  pending.inFlight ??= pollOnce(
    host,
    updateBotRecord,
    sessionId,
    pending,
    recovery,
    options
  ).finally(() => {
    delete pending.inFlight
  })
  return pending.inFlight
}

async function pollOnce(
  host: DingTalkHostService | null,
  updateBotRecord: UpdateBotRecord,
  sessionId: string,
  pending: PendingQr,
  recovery?: DingTalkCredentialRecovery,
  options?: DingTalkRegisterOptions
): Promise<QrPollResult> {
  const { signal } = pending.controller
  let completed = pending.completed
  if (!completed) {
    const polled = await pollDingTalkRegistration(pending.session, options)
    if (signal.aborted) {
      return { ok: true, value: { status: 'expired' } }
    }
    if (polled.status === 'pending') {
      return { ok: true, value: polled }
    }
    if (polled.status !== 'completed') {
      qrSessions.delete(sessionId)
      return { ok: true, value: polled }
    }
    completed = { clientId: polled.clientId, clientSecret: polled.clientSecret }
    pending.completed = completed
  }
  try {
    const res = await saveAndConnectDingTalkApp(
      host,
      updateBotRecord,
      { botId: pending.botId, ...completed, origin: 'qr' },
      recovery,
      signal
    )
    if (res.status === 'auth_error') {
      qrSessions.delete(sessionId)
      return { ok: true, value: { status: 'error', error: res.error } }
    }
    qrSessions.delete(sessionId)
    return { ok: true, value: res }
  } catch (error) {
    if (signal.aborted && error === signal.reason) {
      return { ok: true, value: { status: 'expired' } }
    }
    return { ok: false, error: error instanceof Error ? error.message : 'connect_failed' }
  }
}

export function cancelDingTalkQrSession(sessionId: string): void {
  qrSessions.get(sessionId)?.controller.abort()
  qrSessions.delete(sessionId)
}

export function toDingTalkAppStatus(state: DingTalkAppRuntimeState): ConnectorDingTalkAppStatus {
  return {
    clientId: state.clientId,
    botId: state.botId,
    ...(state.robotName ? { robotName: state.robotName } : {}),
    ...(state.ownerStaffId ? { ownerStaffId: state.ownerStaffId } : {}),
    ...(state.ownerName ? { ownerName: state.ownerName } : {}),
    streamState: state.streamState,
    ...(state.streamFailureReason ? { streamFailureReason: state.streamFailureReason } : {}),
    ...(state.pairingCode ? { pairingCode: state.pairingCode } : {}),
    ...(state.lastInboundMessageAt !== undefined
      ? { lastInboundMessageAt: state.lastInboundMessageAt }
      : {})
  }
}

export async function saveAndConnectDingTalkApp(
  initialHost: DingTalkHostService | null,
  updateBotRecord: UpdateBotRecord,
  input: {
    botId: string
    clientId: string
    clientSecret: string
    origin: 'qr' | 'manual'
    replaceClientId?: string
    /** From the bot record, when recovery rewrites an unreadable store: keeps the paired owner. */
    known?: { ownerStaffId?: string; ownerName?: string; robotName?: string }
  },
  recovery?: DingTalkCredentialRecovery,
  signal?: AbortSignal
): Promise<ConnectorDingTalkConnectResult> {
  // Secret rotation updates the robot in place; a different Client ID is Remove + Add.
  if (input.replaceClientId && input.replaceClientId !== input.clientId) {
    throw new Error('client_id_mismatch')
  }
  const baseUrl = initialHost?.apiBaseUrl ?? recovery?.domainOverride
  const probe = await new DingTalkRestClient({
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    ...(baseUrl ? { baseUrl } : {})
  }).probe()
  if (probe.status === 'auth_error') {
    return { status: 'auth_error', error: 'invalid_credentials' }
  }
  if (!initialHost && !recovery) {
    throw new Error('dingtalk_off')
  }
  const existing = initialHost ? await initialHost.credentialStore.getApp(input.clientId) : null
  const same = existing?.botId === input.botId ? existing : null
  const credInput: DingTalkAppCredentialInput = {
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    botId: input.botId,
    origin: same?.origin ?? input.origin,
    ...withValue('ownerStaffId', same?.ownerStaffId ?? input.known?.ownerStaffId),
    ...withValue('ownerName', same?.ownerName ?? input.known?.ownerName),
    ...withValue('robotName', same?.robotName ?? input.known?.robotName),
    ...(same?.cardTemplateId ? { cardTemplateId: same.cardTemplateId } : {})
  }
  // Cancellation is checked before each credential write; once stored, linking finishes so the
  // secret is never left orphaned.
  signal?.throwIfAborted()
  const host = initialHost ?? (await recovery!.overwriteAndStart(credInput))
  const stored = initialHost ? null : await host.credentialStore.getApp(input.clientId)
  const storedMatches =
    stored &&
    stored.clientSecret === credInput.clientSecret &&
    stored.botId === credInput.botId &&
    stored.ownerStaffId === credInput.ownerStaffId
  if (!storedMatches) {
    signal?.throwIfAborted()
  }
  const saved = storedMatches ? stored : await host.credentialStore.saveApp(credInput)
  await updateBotRecord(input.botId, (record) => ({
    dingtalkApps: [
      ...(record.dingtalkApps ?? []).filter((entry) => entry.clientId !== saved.clientId),
      {
        clientId: saved.clientId,
        ...(saved.robotName ? { robotName: saved.robotName } : {}),
        ...(saved.ownerStaffId ? { ownerStaffId: saved.ownerStaffId } : {}),
        ...(saved.ownerName ? { ownerName: saved.ownerName } : {})
      }
    ]
  }))
  await host.connectAppWithRetry(saved)
  const pairingCode = saved.ownerStaffId ? undefined : host.router.ensurePairingCode(saved.clientId)
  const live = (await host.listAppStates(input.botId)).find((s) => s.clientId === saved.clientId)
  const app = toDingTalkAppStatus(
    live ?? {
      ...saved,
      streamState: host.streamManager.getConnectionState(saved.clientId),
      streamHistory: [],
      apiErrors: []
    }
  )
  return { status: 'connected', app, ...(pairingCode ? { pairingCode } : {}) }
}
