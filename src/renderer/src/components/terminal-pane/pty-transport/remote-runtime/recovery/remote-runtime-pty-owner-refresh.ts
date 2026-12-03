import type { PtyConnectResult } from '../../pty-transport-types'

type OwnerRefreshRetry = (epoch: number) => void

/** One owner refresh per recovery epoch; caller settlement does not restore the spent allowance. */
export class RemoteRuntimePtyOwnerRefresh {
  private current: {
    promise: Promise<PtyConnectResult | undefined>
    settle: ((result?: PtyConnectResult) => void) | null
    retry: OwnerRefreshRetry
  } | null = null

  get retry(): OwnerRefreshRetry | null {
    return this.current?.retry ?? null
  }

  claim(retry: OwnerRefreshRetry): {
    started: boolean
    promise: Promise<PtyConnectResult | undefined>
  } {
    if (this.current) {
      return { started: false, promise: this.current.promise }
    }
    const { promise, resolve } = Promise.withResolvers<PtyConnectResult | undefined>()
    this.current = { promise, settle: resolve, retry }
    return { started: true, promise }
  }

  settle(result?: PtyConnectResult): void {
    const refresh = this.current
    if (refresh?.settle) {
      const settle = refresh.settle
      refresh.settle = null
      settle(result)
    }
  }

  clear(result?: PtyConnectResult): void {
    this.settle(result)
    this.current = null
  }
}
