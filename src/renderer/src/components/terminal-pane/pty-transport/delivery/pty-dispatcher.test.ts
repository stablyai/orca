import { expect, it, vi } from 'vitest'
import { takeCurrentTerminalDeliveryCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { ptyDataHandlers } from '../shutdown/pty-shutdown-data-suspension'
import { ensurePtyDispatcher, ptyWriteUnavailableHandlers } from './pty-dispatcher'
import {
  ackPtyData,
  deliverPtyDataWithDeferredAck,
  getProcessedPtyCharTotals
} from './terminal-pty-ack-gate'
import {
  recordPtyDataReceived,
  getTerminalDeliveryWatchdogDiagnostics,
  stopTerminalDeliveryWatchdog
} from './terminal-delivery-watchdog'

it('resets credit on every new port and recovers mounted panes only on restart', async () => {
  vi.useFakeTimers()
  let reset!: () => void
  const acks: number[] = []
  const report = Promise.withResolvers<{ inFlightTotalChars: number; msSinceLastAck: null }>()
  let reported = false
  let reconnect!: () => void
  const subscribe = (): (() => void) => () => {}
  vi.stubGlobal('window', {
    api: {
      pty: {
        onDeliveryReset(listener: () => void) {
          reset = listener
          return () => {}
        },
        ackData(_id: string, _delta: number, total: number) {
          acks.push(total)
        },
        reportRendererDeliveryState() {
          reported = true
          return report.promise
        },
        onReconnected(listener: () => void) {
          reconnect = listener
          return () => {}
        },
        onData: subscribe,
        onReplay: subscribe,
        onExit: subscribe
      }
    }
  })
  try {
    ensurePtyDispatcher()
    const recovered: string[] = []
    for (const id of ['first', 'second']) {
      ptyWriteUnavailableHandlers.set(id, () => {
        expect(getProcessedPtyCharTotals()).toEqual({})
        expect(getTerminalDeliveryWatchdogDiagnostics().receivedCharsByPty).toEqual({})
        recovered.push(id)
      })
    }
    ptyDataHandlers.set('first', () => {})
    recordPtyDataReceived('first', 100_000)
    ackPtyData('first', 100_000)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reported).toBe(true)
    let release!: () => void
    deliverPtyDataWithDeferredAck('first', 3, () => {
      release = takeCurrentTerminalDeliveryCredit()!
    })
    reset()
    release()
    report.resolve({ inFlightTotalChars: 100_000, msSinceLastAck: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(getTerminalDeliveryWatchdogDiagnostics().stallStreakTicks).toBe(0)
    expect(recovered).toEqual([])
    recordPtyDataReceived('first', 8_000)
    recordPtyDataReceived('first', 8_000)
    ackPtyData('first', 8_000)
    await Promise.resolve()
    expect(acks).toEqual([100_000, 8_000])
    ackPtyData('first', 8_000)
    reset()
    reconnect()
    await Promise.resolve()
    expect(acks).toEqual([100_000, 8_000])
    expect(recovered).toEqual(['first', 'second'])
    expect(getProcessedPtyCharTotals()).toEqual({})
  } finally {
    stopTerminalDeliveryWatchdog()
    ptyWriteUnavailableHandlers.clear()
    ptyDataHandlers.delete('first')
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
