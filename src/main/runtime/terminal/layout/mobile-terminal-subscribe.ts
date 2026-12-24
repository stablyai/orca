import { OrcaRuntimeWithApplyLayout } from './terminal-layout-application'

export type MobileSubscribeOptions = {
  intent?: 'user'
  presenceOwner?: AbortSignal
}

export abstract class OrcaRuntimeWithHandleMobileSubscribe extends OrcaRuntimeWithApplyLayout {
  protected abstract handleMobileSubscribeInternal(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean>

  // Runtime owns mobile fitting; retain separate client records per PTY. Desktop-mode subscriptions only watch and must not claim the floor.
  async handleMobileSubscribe(
    ptyId: string,
    clientId: string,
    viewport?: { cols: number; rows: number },
    options?: MobileSubscribeOptions
  ): Promise<boolean> {
    try {
      return await this.handleMobileSubscribeInternal(ptyId, clientId, viewport, options)
    } finally {
      // Every subscribe path mutates mobileSubscribers — resync the daemon
      // background mark once, whatever branch returned.
      this.notifyRemoteTerminalViewPresenceChanged(ptyId)
    }
  }
}
