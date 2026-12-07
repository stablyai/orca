import { randomUUID } from 'node:crypto'
import {
  FEISHU_APP_ALREADY_CONNECTED,
  FEISHU_APP_ID,
  isFeishuAuthorizationUrl,
  type FeishuDmAllowlist,
  type FeishuGroupPolicy,
  type FeishuQrBeginResult,
  type FeishuQrErrorCode,
  type FeishuQrRules,
  type FeishuQrStatus
} from '../../shared/bots/feishu-local'
import {
  APP_PRESET,
  CLIENT_SECRET,
  FEISHU_DOMAIN,
  LARK_DOMAIN,
  TENANT_EVENTS,
  TENANT_SCOPES
} from './feishu-qr-app-spec'
import { feishuQrErrorCode, readField } from './feishu-qr-errors'
import { registerFeishuApp } from './feishu-qr-register'
import type {
  FeishuQrRegister,
  FeishuQrRegisterOptions,
  FeishuQrRegisterResult
} from './feishu-qr-register'

export type {
  FeishuQrRegister,
  FeishuQrRegisterOptions,
  FeishuQrRegisterResult
} from './feishu-qr-register'

export const QR_READY_TIMEOUT_MS = 15_000

export type FeishuQrSetup = {
  appId: string
  appSecret: string
  dmAllowlist?: FeishuDmAllowlist
  group?: FeishuGroupPolicy
}

export type FeishuQrAuthOptions = {
  register?: FeishuQrRegister
  connect: (botId: string, setup: FeishuQrSetup, signal?: AbortSignal) => Promise<void>
  /** Session id and error code only; never the authorization URL or secret. */
  log?: (message: string) => void
  qrTimeoutMs?: number
  createSessionId?: () => string
}

type Session = {
  botId: string
  id: string
  controller: AbortController
  timer: ReturnType<typeof setTimeout> | null
  settled: boolean
  status: FeishuQrStatus
  authUrl: string | null
  expireIn: number
  beginResolved: boolean
  resolveBegin: (result: FeishuQrBeginResult) => void
}

const defaultRegister: FeishuQrRegister = registerFeishuApp

/**
 * One QR authorization session for the whole app: `begin` cancels any existing
 * session, regardless of bot. It resolves with the QR artifact (never the
 * secret); the credentials go through `connect` and are then dropped.
 */
export class FeishuQrAuth {
  private readonly sessions = new Map<string, Session>()
  private readonly current = new Map<string, string>()
  private readonly register: FeishuQrRegister
  private readonly connect: (
    botId: string,
    setup: FeishuQrSetup,
    signal?: AbortSignal
  ) => Promise<void>
  private readonly log: (message: string) => void
  private readonly qrTimeoutMs: number
  private readonly createSessionId: () => string

  constructor(options: FeishuQrAuthOptions) {
    this.register = options.register ?? defaultRegister
    this.connect = options.connect
    this.log = options.log ?? (() => {})
    this.qrTimeoutMs =
      options.qrTimeoutMs && options.qrTimeoutMs > 0 ? options.qrTimeoutMs : QR_READY_TIMEOUT_MS
    this.createSessionId = options.createSessionId ?? randomUUID
  }

  begin(botId: string, input: FeishuQrRules = {}): Promise<FeishuQrBeginResult> {
    this.cancelAll()
    let resolveBegin: (result: FeishuQrBeginResult) => void = () => {}
    const started = new Promise<FeishuQrBeginResult>((resolve) => {
      resolveBegin = resolve
    })
    const session: Session = {
      botId,
      id: this.createSessionId(),
      controller: new AbortController(),
      timer: null,
      settled: false,
      status: { status: 'waiting' },
      authUrl: null,
      expireIn: 0,
      beginResolved: false,
      resolveBegin
    }
    this.sessions.set(session.id, session)
    this.current.set(botId, session.id)
    session.timer = setTimeout(() => this.fail(session, 'timeout'), this.qrTimeoutMs)

    const options: FeishuQrRegisterOptions = {
      domain: FEISHU_DOMAIN,
      larkDomain: LARK_DOMAIN,
      source: 'orca',
      appPreset: { ...APP_PRESET },
      addons: {
        scopes: { tenant: [...TENANT_SCOPES] },
        events: { items: { tenant: [...TENANT_EVENTS] } }
      },
      // Why: the official page decides between a new app and an existing one, so the phone can
      // replace a bot in place; the dialog confirms that before the QR code is shown.
      signal: session.controller.signal,
      onQRCodeReady: (info) => this.handleQrReady(session, info),
      onStatusChange: (info) => {
        if (!session.settled) {
          this.log(info.status)
        }
      }
    }

    void Promise.resolve()
      .then(() => this.register(options))
      .then((result) => this.handleSuccess(session, botId, input, result))
      .catch((error: unknown) => this.handleFailure(session, error))
    return started
  }

  status(botId: string, sessionId: string): FeishuQrStatus {
    const session = this.sessions.get(sessionId)
    if (!session || session.botId !== botId) {
      return { status: 'error', error: 'cancelled' }
    }
    return session.status
  }

  cancel(botId: string, sessionId: string): boolean {
    const session = this.sessions.get(sessionId)
    if (!session || session.botId !== botId) {
      return false
    }
    this.cancelSession(session)
    return true
  }

  cancelAll(): void {
    for (const id of this.current.values()) {
      const session = this.sessions.get(id)
      if (session) {
        this.cancelSession(session)
      }
    }
  }

  private cancelSession(session: Session): void {
    const wasSettled = session.settled
    this.settle(session)
    session.status = { status: 'error', error: 'cancelled' }
    this.settleBegin(session, { ok: false, error: 'cancelled' })
    session.authUrl = null
    this.sessions.delete(session.id)
    this.forgetCurrent(session)
    if (!wasSettled) {
      this.log('cancelled')
    }
  }

  /** A settled session keeps its final status for `status`, but must not be cancelled again. */
  private forgetCurrent(session: Session): void {
    if (this.current.get(session.botId) === session.id) {
      this.current.delete(session.botId)
    }
  }

  private handleQrReady(session: Session, info: { url: string; expireIn: number }): void {
    if (session.settled) {
      return
    }
    this.clearTimer(session)
    const authUrl = typeof info?.url === 'string' ? info.url : ''
    if (!isFeishuAuthorizationUrl(authUrl)) {
      this.fail(session, 'unknown')
      return
    }
    session.authUrl = authUrl
    session.expireIn = Number.isFinite(info?.expireIn) ? info.expireIn : 0
    session.status = { status: 'waiting' }
    this.settleBegin(session, {
      ok: true,
      sessionId: session.id,
      authUrl,
      expireIn: session.expireIn
    })
  }

  private async handleSuccess(
    session: Session,
    botId: string,
    input: FeishuQrRules,
    result: FeishuQrRegisterResult
  ): Promise<void> {
    if (session.settled) {
      return
    }
    this.clearTimer(session)
    const appId = typeof result?.client_id === 'string' ? result.client_id : ''
    const appSecret = typeof result?.client_secret === 'string' ? result.client_secret : ''
    if (!FEISHU_APP_ID.test(appId) || !CLIENT_SECRET.test(appSecret)) {
      this.fail(session, 'unknown')
      return
    }
    if (readField(result.user_info, 'tenant_brand') === 'lark') {
      this.fail(session, 'lark')
      return
    }
    try {
      await this.connect(
        botId,
        {
          appId,
          appSecret,
          ...(input.dmAllowlist ? { dmAllowlist: input.dmAllowlist } : {}),
          ...(input.group ? { group: input.group } : {})
        },
        session.controller.signal
      )
    } catch (error) {
      this.fail(
        session,
        error instanceof Error && error.message === FEISHU_APP_ALREADY_CONNECTED
          ? 'already-connected'
          : 'save-failed',
        appId
      )
      return
    }
    if (session.settled) {
      return
    }
    this.settle(session)
    session.status = { status: 'connected' }
    if (!session.beginResolved) {
      this.settleBegin(
        session,
        session.authUrl
          ? {
              ok: true,
              sessionId: session.id,
              authUrl: session.authUrl,
              expireIn: session.expireIn
            }
          : { ok: false, error: 'unknown' }
      )
    }
    session.authUrl = null
    this.forgetCurrent(session)
  }

  private handleFailure(session: Session, error: unknown): void {
    if (session.settled) {
      return
    }
    this.fail(session, feishuQrErrorCode(error))
  }

  private fail(session: Session, code: FeishuQrErrorCode, appId?: string): void {
    if (session.settled) {
      return
    }
    this.settle(session)
    session.status = {
      status: 'error',
      error: code,
      ...(appId && FEISHU_APP_ID.test(appId) ? { appId } : {})
    }
    this.settleBegin(session, { ok: false, error: code })
    session.authUrl = null
    this.forgetCurrent(session)
    if (code !== 'cancelled') {
      this.log(code)
    }
  }

  private settle(session: Session): void {
    if (session.settled) {
      return
    }
    session.settled = true
    this.clearTimer(session)
    try {
      session.controller.abort()
    } catch {
      // A listener must not break the flow.
    }
  }

  private clearTimer(session: Session): void {
    if (session.timer === null) {
      return
    }
    clearTimeout(session.timer)
    session.timer = null
  }

  private settleBegin(session: Session, result: FeishuQrBeginResult): void {
    if (session.beginResolved) {
      return
    }
    session.beginResolved = true
    session.resolveBegin(result)
  }
}
