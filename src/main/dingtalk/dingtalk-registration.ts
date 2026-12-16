import { randomUUID } from 'node:crypto'
import {
  DINGTALK_SETUP_FAILED,
  DingTalkCredentialsSchema,
  type DingTalkCredentials,
  type DingTalkRegistration,
  type DingTalkRegistrationState
} from '../../shared/connector-bot-dingtalk-contract'
import { DingTalkHttp, dingTalkString } from './dingtalk-http'

const REGISTRATION_SOURCE = 'ORCA'
const REGISTRATION_HOST = 'https://oapi.dingtalk.com'
const WAITING_STATES = new Set([
  'CREATED',
  'WAITING',
  'SCANNED',
  'CREATING',
  'SELECTING',
  'PUBLISHING',
  'APPROVING',
  'PENDING',
  'PROCESSING',
  'CONFIRMING'
])

type Session = DingTalkRegistration & {
  botId: string
  deviceCode: string
  abort: AbortController
  nextPoll: number
  expires: ReturnType<typeof setTimeout>
  polling?: Promise<DingTalkRegistrationState>
  ready?: DingTalkCredentials & { ownerStaffId?: string; robotName?: string }
}

export class DingTalkRegistrationService {
  private readonly sessions = new Map<string, Session>()

  constructor(
    private readonly lifetime: AbortSignal,
    private readonly http = new DingTalkHttp({ baseUrl: REGISTRATION_HOST })
  ) {
    lifetime.addEventListener(
      'abort',
      () => this.sessions.forEach((session) => this.cancel(session.id)),
      { once: true }
    )
  }

  async start(botId: string, signal?: AbortSignal): Promise<DingTalkRegistration> {
    for (const session of this.sessions.values()) {
      if (session.botId === botId || session.expiresAt <= Date.now()) {
        this.cancel(session.id)
      }
    }
    const requestSignal = signal ? AbortSignal.any([signal, this.lifetime]) : this.lifetime
    const source = process.env.ORCA_DINGTALK_REGISTRATION_SOURCE?.trim() || REGISTRATION_SOURCE
    const init = await this.request('init', { source }, requestSignal)
    const nonce = dingTalkString(init.nonce)
    if (!nonce) {
      throw new Error(DINGTALK_SETUP_FAILED)
    }
    const begin = await this.request('begin', { nonce }, requestSignal)
    requestSignal.throwIfAborted()
    const deviceCode = dingTalkString(begin.device_code)
    const verificationUrl = new URL(dingTalkString(begin.verification_uri_complete) ?? '')
    if (
      !deviceCode ||
      verificationUrl.protocol !== 'https:' ||
      !verificationUrl.hostname.endsWith('.dingtalk.com') ||
      verificationUrl.username ||
      verificationUrl.password ||
      this.sessions.size >= 8
    ) {
      throw new Error(DINGTALK_SETUP_FAILED)
    }
    const expiresAt = Date.now() + seconds(begin.expires_in, 600, 7_200)
    const publicState = {
      id: randomUUID(),
      verificationUrl: verificationUrl.href,
      expiresAt,
      intervalMs: seconds(begin.interval, 3, 30)
    }
    const expires = setTimeout(() => this.cancel(publicState.id), expiresAt - Date.now()).unref()
    this.sessions.set(publicState.id, {
      ...publicState,
      botId,
      deviceCode,
      abort: new AbortController(),
      nextPoll: 0,
      expires
    })
    return publicState
  }

  cancel(id: string): void {
    const session = this.sessions.get(id)
    this.sessions.delete(id)
    clearTimeout(session?.expires)
    session?.abort.abort()
  }

  poll(id: string): Promise<DingTalkRegistrationState> {
    const session = this.sessions.get(id)
    if (!session || session.expiresAt <= Date.now()) {
      this.cancel(id)
      return Promise.resolve('expired')
    }
    if (session.ready) {
      return Promise.resolve('ready')
    }
    if (session.polling) {
      return session.polling
    }
    if (session.nextPoll > Date.now()) {
      return Promise.resolve('waiting')
    }
    session.nextPoll = Date.now() + session.intervalMs
    session.polling = this.check(session)
      .catch((error: unknown) => {
        if (session.abort.signal.aborted) {
          return 'expired' as const
        }
        throw error
      })
      .finally(() => {
        session.polling = undefined
      })
    return session.polling
  }

  private async check(session: Session): Promise<DingTalkRegistrationState> {
    const { signal } = session.abort
    const body = await this.request('poll', { device_code: session.deviceCode }, signal)
    if (signal.aborted || session.expiresAt <= Date.now()) {
      return 'expired'
    }
    const status = String(body.status).trim().toUpperCase()
    if (WAITING_STATES.has(status)) {
      return 'waiting'
    }
    const credentials = DingTalkCredentialsSchema.safeParse({
      clientId: body.client_id,
      clientSecret: body.client_secret
    })
    if (status === 'SUCCESS' && credentials.success) {
      const staffId = dingTalkString(body.user_id)?.trim() || dingTalkString(body.staffId)?.trim()
      const name = dingTalkString(body.robot_name)?.trim()
      session.ready = {
        ...credentials.data,
        robotName: name && name.length <= 128 ? name : undefined,
        ownerStaffId: staffId && /^\S{1,128}$/.test(staffId) ? staffId : undefined
      }
      return 'ready'
    }
    this.cancel(session.id)
    return status === 'EXPIRED' ? 'expired' : 'failed'
  }

  private request(phase: 'init' | 'begin' | 'poll', body: object, signal: AbortSignal) {
    return this.http.request(`/app/registration/${phase}`, body, { signal })
  }

  async finish(
    id: string,
    connect: (
      botId: string,
      creds: DingTalkCredentials,
      owner?: string,
      robotName?: string
    ) => Promise<void>
  ): Promise<void> {
    const session = this.sessions.get(id)
    if (!session?.ready || session.expiresAt <= Date.now()) {
      throw new Error(DINGTALK_SETUP_FAILED)
    }
    this.cancel(id)
    const { ownerStaffId, robotName, ...credentials } = session.ready
    await connect(session.botId, credentials, ownerStaffId, robotName)
  }
}

function seconds(value: unknown, fallback: number, max: number): number {
  return Math.min(max, Math.max(1, Number(value) || fallback)) * 1_000
}
