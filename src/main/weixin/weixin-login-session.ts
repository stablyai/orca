// One in-flight Weixin bind scan: QR fetch, long-poll statuses, refresh limit, PIN wait and cancel.
import type {
  ConnectorWeixinLoginStatus,
  WeixinLoginState
} from '../../shared/connector-bot-weixin-contract'
import { trustedWeixinBaseUrl, WeixinApiError, type WeixinQrStatus } from './weixin-api-types'
import type { WeixinProtocolClient } from './weixin-protocol-client'

/** A bind QR that expired more than this many times is not refreshed again. */
export const WEIXIN_MAX_QR_REFRESHES = 3
const DEFAULT_LOGIN_LIFETIME_MS = 10 * 60 * 1000
const DEFAULT_POLL_DELAY_MS = 300

export type WeixinLoginAccount = {
  ilinkBotId: string
  botToken: string
  baseUrl: string
  scanUserId?: string
}

export type WeixinLoginSessionOptions = {
  client: WeixinProtocolClient
  onConfirmed: (account: WeixinLoginAccount) => Promise<void>
  onStatusChange?: (status: ConnectorWeixinLoginStatus) => void
  now?: () => number
  maxLifetimeMs?: number
  /** Delay between a settled status and the next poll; long polls already wait server-side. */
  pollDelayMs?: number
}

function needsVerifyCode(status: string): boolean {
  return status.includes('need_verifycode')
}

export class WeixinLoginSession {
  private readonly now: () => number
  private readonly maxLifetimeMs: number
  private readonly pollDelayMs: number
  private status: ConnectorWeixinLoginStatus = { state: 'idle' }
  private qrcode: string | null = null
  private verifyCode: string | null = null
  private refreshCount = 0
  private redirectClient: WeixinProtocolClient | null = null
  private abort: AbortController | null = null
  private loop: Promise<void> | null = null
  private pinWaiter: ((code: string | null) => void) | null = null

  constructor(private readonly options: WeixinLoginSessionOptions) {
    this.now = options.now ?? Date.now
    this.maxLifetimeMs = options.maxLifetimeMs ?? DEFAULT_LOGIN_LIFETIME_MS
    this.pollDelayMs = options.pollDelayMs ?? DEFAULT_POLL_DELAY_MS
  }

  current(): ConnectorWeixinLoginStatus {
    return { ...this.status }
  }

  state(): WeixinLoginState {
    return this.status.state
  }

  /** Starts (or restarts) the scan; resolves once the first QR is shown or the start failed. */
  async start(): Promise<ConnectorWeixinLoginStatus> {
    this.stopLoop()
    const abort = new AbortController()
    this.abort = abort
    this.refreshCount = 0
    this.verifyCode = null
    this.redirectClient = null
    if (!(await this.fetchQr(abort))) {
      return this.current()
    }
    this.loop = this.run(abort)
    return this.current()
  }

  submitVerifyCode(code: string): boolean {
    if (this.status.state !== 'need_verify_code' || !this.pinWaiter) {
      return false
    }
    const waiter = this.pinWaiter
    this.pinWaiter = null
    this.verifyCode = code.trim()
    waiter(this.verifyCode)
    return true
  }

  cancel(reason = 'cancelled'): void {
    this.stopLoop()
    if (this.status.state !== 'idle' && this.status.state !== 'confirmed') {
      this.setStatus({ state: 'cancelled', reason })
    }
  }

  /** Settles the running loop, so a restart cannot interleave with it. */
  async settled(): Promise<void> {
    await this.loop?.catch(() => undefined)
  }

  private stopLoop(): void {
    this.abort?.abort()
    this.abort = null
    this.loop = null
    this.qrcode = null
    this.verifyCode = null
    const waiter = this.pinWaiter
    this.pinWaiter = null
    waiter?.(null)
  }

  private setStatus(next: ConnectorWeixinLoginStatus): void {
    this.status = next
    this.options.onStatusChange?.(this.current())
  }

  /** Status polls follow a redirect host; the bind QR itself is always fetched from the fixed host. */
  private statusClient(): WeixinProtocolClient {
    return this.redirectClient ?? this.options.client
  }

  private async fetchQr(abort: AbortController): Promise<boolean> {
    try {
      const qr = await this.options.client.getBotQrcode({ signal: abort.signal })
      if (abort.signal.aborted) {
        return false
      }
      this.qrcode = qr.qrcode
      this.setStatus({
        state: 'waiting',
        qrContent: qr.qrcodeImageContent,
        refreshCount: this.refreshCount
      })
      return true
    } catch (error) {
      if (abort.signal.aborted) {
        return false
      }
      this.setStatus({
        state: 'failed',
        reason:
          error instanceof WeixinApiError && error.kind === 'url_rejected'
            ? 'qr_untrusted_host'
            : 'qr_fetch_failed'
      })
      return false
    }
  }

  private async run(abort: AbortController): Promise<void> {
    const startedAt = this.now()
    while (!abort.signal.aborted) {
      if (this.now() - startedAt > this.maxLifetimeMs) {
        this.setStatus({ state: 'expired', reason: 'scan_timeout' })
        return
      }
      if (!this.qrcode) {
        return
      }
      let status: WeixinQrStatus
      try {
        status = await this.statusClient().getQrcodeStatus({
          qrcode: this.qrcode,
          ...(this.verifyCode ? { verifyCode: this.verifyCode } : {}),
          signal: abort.signal
        })
      } catch {
        // A failed status request is a wait, per the protocol's own client.
        if (abort.signal.aborted) {
          return
        }
        await this.delay(abort)
        continue
      }
      if (abort.signal.aborted) {
        return
      }
      if (await this.apply(status, abort)) {
        return
      }
      await this.delay(abort)
    }
  }

  /** True when the scan ended: confirmed, out of refreshes, or unrecoverably failed. */
  private async apply(status: WeixinQrStatus, abort: AbortController): Promise<boolean> {
    if (status.status === 'confirmed') {
      const baseUrl = status.baseurl ? trustedWeixinBaseUrl(status.baseurl) : null
      if (!baseUrl || !status.ilinkBotId || !status.botToken) {
        this.setStatus({
          state: 'failed',
          reason: baseUrl ? 'qr_confirm_incomplete' : 'qr_untrusted_host',
          ...(this.refreshCount ? { refreshCount: this.refreshCount } : {})
        })
        return true
      }
      this.qrcode = null
      this.setStatus({
        state: 'confirmed',
        ilinkBotId: status.ilinkBotId,
        ...(this.refreshCount ? { refreshCount: this.refreshCount } : {})
      })
      await this.options.onConfirmed({
        ilinkBotId: status.ilinkBotId,
        botToken: status.botToken,
        baseUrl,
        ...(status.ilinkUserId ? { scanUserId: status.ilinkUserId } : {})
      })
      return true
    }
    if (status.status === 'scaned') {
      this.verifyCode = null
      this.setStatus({ ...this.status, state: 'scanned' })
      return false
    }
    if (needsVerifyCode(status.status)) {
      // The digits just sent were refused; the next poll asks for new ones.
      this.verifyCode = null
      this.setStatus({ ...this.status, state: 'need_verify_code' })
      const code = await this.waitForVerifyCode(abort)
      return code === null
    }
    if (status.status === 'scaned_but_redirect') {
      if (status.redirectHost) {
        const redirected = this.statusClient().forBaseUrl(`https://${status.redirectHost}`)
        if (!redirected) {
          this.setStatus({ state: 'failed', reason: 'qr_untrusted_host' })
          return true
        }
        this.redirectClient = redirected
      }
      return false
    }
    if (status.status === 'expired' || status.status === 'verify_code_blocked') {
      return await this.refresh(abort)
    }
    if (status.status === 'binded_redirect') {
      this.setStatus({ state: 'failed', reason: 'already_binded' })
      return true
    }
    return false
  }

  private async refresh(abort: AbortController): Promise<boolean> {
    this.verifyCode = null
    this.refreshCount += 1
    if (this.refreshCount > WEIXIN_MAX_QR_REFRESHES) {
      this.setStatus({ state: 'expired', reason: 'refresh_limit', refreshCount: this.refreshCount })
      return true
    }
    this.setStatus({ state: 'refreshing', refreshCount: this.refreshCount })
    try {
      const fetched = await this.options.client.getBotQrcode({ signal: abort.signal })
      if (abort.signal.aborted) {
        return true
      }
      this.qrcode = fetched.qrcode
      this.setStatus({
        state: 'waiting',
        qrContent: fetched.qrcodeImageContent,
        refreshCount: this.refreshCount
      })
      return false
    } catch {
      if (!abort.signal.aborted) {
        this.setStatus({
          state: 'failed',
          reason: 'qr_fetch_failed',
          refreshCount: this.refreshCount
        })
      }
      return true
    }
  }

  private waitForVerifyCode(abort: AbortController): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      if (abort.signal.aborted) {
        resolve(null)
        return
      }
      this.pinWaiter = resolve
      abort.signal.addEventListener(
        'abort',
        () => {
          if (this.pinWaiter === resolve) {
            this.pinWaiter = null
            resolve(null)
          }
        },
        { once: true }
      )
    })
  }

  private delay(abort: AbortController): Promise<void> {
    return new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }, this.pollDelayMs)
      timer.unref?.()
      abort.signal.addEventListener('abort', onAbort, { once: true })
    })
  }
}
