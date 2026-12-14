// One bind scan at a time for the Weixin host: the QR shown, the PIN wait, and the confirmed account.
import type { ConnectorWeixinLoginStatus } from '../../shared/connector-bot-weixin-contract'
import { WeixinLoginSession, type WeixinLoginAccount } from './weixin-login-session'
import { WeixinProtocolClient, type WeixinProtocolClientOptions } from './weixin-protocol-client'

export type WeixinLoginCoordinatorDeps = {
  clientOptions: () => WeixinProtocolClientOptions
  onConfirmed: (botId: string, account: WeixinLoginAccount) => Promise<void>
  onStatusChange?: () => void
  now?: () => number
}

export class WeixinLoginCoordinator {
  private session: WeixinLoginSession | null = null
  private botId: string | null = null

  constructor(private readonly deps: WeixinLoginCoordinatorDeps) {}

  /** A scan already running is cancelled first, so only one QR can be answered at a time. */
  async start(botId: string): Promise<ConnectorWeixinLoginStatus> {
    this.session?.cancel('restarted')
    this.botId = botId
    const session = new WeixinLoginSession({
      client: new WeixinProtocolClient(this.deps.clientOptions()),
      onStatusChange: () => this.deps.onStatusChange?.(),
      onConfirmed: async (account) => {
        await this.deps.onConfirmed(this.botId ?? botId, account)
      },
      ...(this.deps.now ? { now: this.deps.now } : {})
    })
    this.session = session
    return await session.start()
  }

  status(): ConnectorWeixinLoginStatus {
    return this.session?.current() ?? { state: 'idle' }
  }

  submitVerifyCode(code: string): boolean {
    return this.session?.submitVerifyCode(code) ?? false
  }

  cancel(): void {
    // The cancelled state stays readable, so the dialog can say why the QR went away.
    this.session?.cancel()
  }
}
