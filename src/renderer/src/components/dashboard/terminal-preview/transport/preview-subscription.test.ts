import { expect, it } from 'vitest'
import type {
  TerminalPreviewConnectResult,
  TerminalPreviewDataPayload
} from '../../../../../../shared/terminal/replay/terminal-preview'
import { subscribeToPreview } from './preview-subscription'

it('discards a retired snapshot and late write credit while resuming a live preview', async () => {
  const ptyId = 'preview'
  const snapshots: string[] = []
  const credits: number[] = []
  const writes: (() => void)[] = []
  const pending = Promise.withResolvers<TerminalPreviewConnectResult>()
  let delivery!: (available: boolean) => void
  let data!: (payload: TerminalPreviewDataPayload) => void
  let attempt = 0
  const stop = subscribeToPreview(
    {
      onDeliveryChanged(listener) {
        delivery = listener
        return () => {}
      },
      onData(listener) {
        data = listener
        return () => {}
      },
      connect: async () => {
        attempt++
        if (attempt === 2) {
          return pending.promise
        }
        return { snapshot: { data: String(attempt), cols: 80, rows: 24 }, replay: [] }
      },
      ack: async (_, bytes) => {
        credits.push(bytes)
      },
      unsubscribe: async () => {},
      input: async () => false,
      fit: async () => null
    },
    ptyId,
    {
      replay: ({ snapshot }) => snapshots.push(snapshot!.data),
      write: (_, done) => writes.push(done),
      resetGrid: () => {},
      unavailable: () => snapshots.push('gone')
    }
  )
  try {
    await expect.poll(() => snapshots).toEqual(['1'])
    data({ type: 'data', ptyId, data: 'old', bytes: 3 })
    delivery(false)
    delivery(true)
    delivery(false)
    pending.reject(new Error('Disconnected'))
    delivery(true)
    await expect.poll(() => snapshots).toEqual(['1', '3'])
    data({ type: 'data', ptyId, data: 'live', bytes: 4 })
    for (const done of writes) {
      done()
    }
    expect(credits).toEqual([4])
  } finally {
    stop()
  }
})
