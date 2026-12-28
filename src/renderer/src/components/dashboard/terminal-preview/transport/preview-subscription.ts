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
    replay(connection: TerminalPreviewConnectResult, replace: boolean, onDiscard: () => void): void
    write(data: string, done: (discarded?: true) => void, live?: boolean): void
    resetGrid(): void
    unavailable(): void
  }
): () => void {
  let disposed = false
  let delivery = 0
  let refreshing = false
  let refreshAgain = false
  let draining = false
  let initialized = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const pending: Data[] = []

  function cancelRetry(): void {
    clearTimeout(retryTimer)
    retryTimer = undefined
  }

  function writeLive(payload: Data): void {
    const source = delivery
    let acknowledged = false
    try {
      view.write(
        payload.data,
        (discarded) => {
          if (!disposed && source === delivery) {
            void api.ack(ptyId, payload.bytes, discarded)
            acknowledged = true
          }
        },
        true
      )
    } catch (error) {
      // Keep a settled write from tearing down the shared transport.
      if (!acknowledged) {
        throw error
      }
      reportError(error)
    }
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
    // A broken replacement cannot be repaired by more incremental output.
    function unavailable(): void {
      if (!disposed && source === delivery) {
        dispose()
        view.unavailable()
      }
    }
    if (!connection?.snapshot) {
      unavailable()
      return
    }
    if (!connection.resyncRequired) {
      cancelRetry()
    }
    try {
      view.replay(connection, initialized, unavailable)
    } catch (error) {
      unavailable()
      reportError(error)
      return
    }
    if (disposed || source !== delivery) {
      return
    }
    initialized = true
    for (const payload of pending.splice(0)) {
      writeLive(payload)
    }
    if (connection.resyncRequired || refreshAgain) {
      refreshAgain = false
      refreshAfterDrain(connection.resyncRequired)
    }
  }

  // A transport can reopen while the old parser still owns output and its acknowledgements.
  function refreshAfterDrain(retry = false): void {
    if (!initialized || refreshing) {
      void refresh()
      return
    }
    if (draining || retryTimer) {
      return
    }
    const source = delivery
    draining = true
    function afterDrain(discarded?: true): void {
      if (disposed || source !== delivery) {
        return
      }
      draining = false
      if (retry || discarded) {
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          if (discarded) {
            refreshAfterDrain(retry)
          } else {
            void refresh()
          }
        }, RESYNC_RETRY_DELAY_MS)
      } else {
        void refresh()
      }
    }
    try {
      view.write('', afterDrain)
    } catch (error) {
      if (source === delivery && draining) {
        draining = false
      }
      reportError(error)
    }
  }

  const offDelivery = api.onDeliveryChanged?.((available) => {
    // A retired document owns all outstanding snapshot completions and output credits.
    delivery++
    draining = false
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
      refreshAfterDrain()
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
