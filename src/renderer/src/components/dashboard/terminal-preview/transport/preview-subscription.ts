import type {
  TerminalPreviewConnectResult,
  TerminalPreviewDataPayload
} from '../../../../../../shared/terminal/replay/terminal-preview'

const PREVIEW_SCROLLBACK_ROWS = 24
const RESYNC_RETRY_DELAY_MS = 150
type Data = Extract<TerminalPreviewDataPayload, { type: 'data' }>

export function subscribeToPreview(
  api: typeof window.api.terminalPreview,
  ptyId: string,
  view: {
    replay(connection: TerminalPreviewConnectResult, replace: boolean): void
    write(data: string, done: () => void, live?: boolean): void
    resetGrid(): void
    unavailable(): void
  }
): () => void {
  let disposed = false
  let delivery = 0
  let refreshing = false
  let refreshAgain = false
  let initialized = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const pending: Data[] = []

  function cancelRetry(): void {
    clearTimeout(retryTimer)
    retryTimer = undefined
  }

  function writeLive(payload: Data): void {
    const source = delivery
    view.write(
      payload.data,
      () => {
        if (!disposed && source === delivery) {
          void api.ack(ptyId, payload.bytes)
        }
      },
      true
    )
  }

  async function refresh(): Promise<void> {
    if (refreshing) {
      refreshAgain = true
      return
    }
    const source = delivery
    refreshing = true
    const connection = await api
      .connect(ptyId, { scrollbackRows: PREVIEW_SCROLLBACK_ROWS })
      .catch(() => null)
    if (disposed || source !== delivery) {
      return
    }
    refreshing = false
    if (!connection?.snapshot) {
      dispose()
      view.unavailable()
      return
    }
    if (!connection.resyncRequired) {
      cancelRetry()
    }
    view.replay(connection, initialized)
    initialized = true
    for (const payload of pending.splice(0)) {
      writeLive(payload)
    }
    if (connection.resyncRequired || refreshAgain) {
      refreshAgain = false
      // Drain replay before replacing the frame. Rate-limit repeated snapshot overflow.
      view.write('', () => {
        if (disposed || source !== delivery || retryTimer) {
          return
        }
        if (connection.resyncRequired) {
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            void refresh()
          }, RESYNC_RETRY_DELAY_MS)
        } else {
          void refresh()
        }
      })
    }
  }

  const offDelivery = api.onDeliveryChanged?.((available) => {
    // A retired document owns all outstanding snapshot completions and output credits.
    delivery++
    refreshing = false
    refreshAgain = false
    pending.length = 0
    cancelRetry()
    view.resetGrid()
    if (available && !disposed) {
      void refresh()
    }
  })
  const offData = api.onData((payload) => {
    if (payload.ptyId !== ptyId || disposed) {
      return
    }
    if (payload.type === 'resync') {
      void refresh()
    } else if (initialized) {
      writeLive(payload)
    } else {
      pending.push(payload)
    }
  })
  void refresh()

  function dispose(): void {
    if (!disposed) {
      disposed = true
      cancelRetry()
      offDelivery?.()
      offData()
      void api.unsubscribe(ptyId)
    }
  }
  return dispose
}
