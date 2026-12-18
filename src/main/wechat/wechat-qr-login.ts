// QR self-bind login sessions for WeChat iLink bots: start a scan QR, long-poll it, and on
// `confirmed` run the same connect path the token dialog uses. Mirrors lark-setup-service's
// session map, including the inFlight guard so a retried poll cannot double-connect.
import { randomUUID } from 'node:crypto'
import type {
  ConnectorWechatQrPollResult,
  ConnectorWechatQrStartResult
} from '../../shared/connector-bot-wechat-contract'
import type { Bot } from '../../shared/bot-types'
import type { WechatBotCredentialInput } from './wechat-credential-store'
import type { WechatHostService } from './wechat-host-service'
import { WECHAT_ILINK_BASE_URL, isOfficialWechatHostUrl } from './wechat-api-client'
import {
  WechatQrClient,
  WECHAT_QR_SESSION_TTL_MS,
  type WechatQrStatusResponse
} from './wechat-qr-client'
import { connectWechatBot, type UpdateBotFn } from './wechat-setup-service'
import type { LocalConnectorSetupRecovery } from '../connector-cloud/local-connector-host-rpc'

type QrPollResult = { ok: true; value: ConnectorWechatQrPollResult } | { ok: false; error: string }

type PendingQrEntry = {
  botId: string
  replaceWechatBotId?: string
  qrcode: string
  qrUrl: string
  baseUrl: string
  expiresAt: number
  controller: AbortController
  inFlight?: Promise<QrPollResult>
}

const qrSessions = new Map<string, PendingQrEntry>()

function sweepExpiredQrSessions(now: number = Date.now()): void {
  for (const [id, entry] of qrSessions) {
    if (now >= entry.expiresAt) {
      cancelWechatQrSession(id)
    }
  }
}

export type WechatQrStartResult = ConnectorWechatQrStartResult

export async function startWechatQrSession(
  botId: string,
  replaceWechatBotId?: string
): Promise<{ ok: true; value: WechatQrStartResult } | { ok: false; error: string }> {
  sweepExpiredQrSessions()
  try {
    const client = new WechatQrClient({ baseUrl: WECHAT_ILINK_BASE_URL })
    const qr = await client.start()
    const sessionId = randomUUID()
    const expiresAt = Date.now() + WECHAT_QR_SESSION_TTL_MS
    qrSessions.set(sessionId, {
      botId,
      ...(replaceWechatBotId ? { replaceWechatBotId } : {}),
      qrcode: qr.qrcode,
      qrUrl: qr.qrcodeImgContent,
      baseUrl: WECHAT_ILINK_BASE_URL,
      expiresAt,
      controller: new AbortController()
    })
    return {
      ok: true,
      value: {
        sessionId,
        qrUrl: qr.qrcodeImgContent,
        expiresAt,
        expiresInSec: Math.round(WECHAT_QR_SESSION_TTL_MS / 1_000)
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'qr_start_failed' }
  }
}

export async function pollWechatQrSession(
  host: WechatHostService | null,
  updateBot: UpdateBotFn,
  allBots: readonly Bot[],
  sessionId: string,
  verifyCode?: string,
  recovery?: LocalConnectorSetupRecovery<WechatHostService, WechatBotCredentialInput>
): Promise<QrPollResult> {
  const pending = qrSessions.get(sessionId)
  if (!pending) {
    return { ok: true, value: { status: 'expired' } }
  }
  pending.inFlight ??= pollQrOnce(
    host,
    updateBot,
    allBots,
    sessionId,
    pending,
    verifyCode,
    recovery
  ).finally(() => {
    delete pending.inFlight
  })
  return pending.inFlight
}

async function pollQrOnce(
  host: WechatHostService | null,
  updateBot: UpdateBotFn,
  allBots: readonly Bot[],
  sessionId: string,
  pending: PendingQrEntry,
  verifyCode: string | undefined,
  recovery?: LocalConnectorSetupRecovery<WechatHostService, WechatBotCredentialInput>
): Promise<QrPollResult> {
  const controller = pending.controller
  const { signal } = controller
  const client = new WechatQrClient({ baseUrl: pending.baseUrl })
  let status: WechatQrStatusResponse
  try {
    status = await client.pollStatus(pending.qrcode, verifyCode)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'qr_poll_failed' }
  }
  if (signal.aborted) {
    return { ok: true, value: { status: 'expired' } }
  }

  switch (status.status) {
    case 'wait':
      return { ok: true, value: { status: 'pending' } }
    case 'scaned':
      return { ok: true, value: { status: 'scaned' } }
    case 'need_verifycode':
    case 'confirmed_but_need_verifycode':
      return { ok: true, value: { status: 'need_verifycode' } }
    case 'scaned_but_redirect': {
      // The server may move the scan to another IDC host mid-flow; follow it only while the
      // host stays on the official policy, so a gateway response cannot aim the next query.
      const redirect = status.redirectHost ? `https://${status.redirectHost}` : null
      if (redirect && isOfficialWechatHostUrl(redirect)) {
        pending.baseUrl = `https://${status.redirectHost}`
      }
      return { ok: true, value: { status: 'pending' } }
    }
    case 'expired':
      controller.abort()
      qrSessions.delete(sessionId)
      return { ok: true, value: { status: 'expired' } }
    case 'verify_code_blocked':
      controller.abort()
      qrSessions.delete(sessionId)
      return { ok: true, value: { status: 'error', error: 'verify_code_blocked' } }
    case 'binded_redirect':
      controller.abort()
      qrSessions.delete(sessionId)
      return { ok: true, value: { status: 'error', error: 'binded_redirect' } }
    case 'confirmed':
      return connectConfirmed(host, updateBot, allBots, sessionId, pending, status, recovery)
  }
}

async function connectConfirmed(
  host: WechatHostService | null,
  updateBot: UpdateBotFn,
  allBots: readonly Bot[],
  sessionId: string,
  pending: PendingQrEntry,
  status: WechatQrStatusResponse,
  recovery?: LocalConnectorSetupRecovery<WechatHostService, WechatBotCredentialInput>
): Promise<QrPollResult> {
  if (!status.botToken || !status.ilinkUserId) {
    qrSessions.delete(sessionId)
    return { ok: true, value: { status: 'error', error: 'confirmed_missing_credentials' } }
  }
  const result = await connectWechatBot(
    host,
    updateBot,
    allBots,
    {
      botId: pending.botId,
      token: status.botToken,
      ownerUserId: status.ilinkUserId,
      // A targeted reconnect keeps its replacement target through the QR confirmation too.
      ...(pending.replaceWechatBotId ? { replaceWechatBotId: pending.replaceWechatBotId } : {}),
      // A cancel during the connect probe stops the link before the credential is written.
      signal: pending.controller.signal,
      // The confirmed bind names the host the account lives on; store it so later polling and
      // replies use it. Absent falls back to the default gateway inside connectWechatBot.
      ...(status.baseurl ? { baseUrl: status.baseurl } : {})
    },
    recovery
  )
  if (result.status === 'connected') {
    pending.controller.abort()
    qrSessions.delete(sessionId)
    return {
      ok: true,
      value: {
        status: 'connected',
        wechatBotId: result.wechatBotId,
        ownerUserId: result.ownerUserId
      }
    }
  }
  // A failed connect keeps the session so the owner can retry the poll once the cause clears.
  return { ok: true, value: { status: 'error', error: result.error } }
}

export function cancelWechatQrSession(sessionId: string): void {
  const entry = qrSessions.get(sessionId)
  entry?.controller.abort()
  qrSessions.delete(sessionId)
}
