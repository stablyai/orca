import { expect, it, vi } from 'vitest'
import { takeCurrentTerminalDeliveryCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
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

it('discards pending and deferred credit before recovering every mounted pane on restart', () => {
  let reconnect!: () => void
  const subscribe = (): (() => void) => () => {}
  vi.stubGlobal('window', {
    api: {
      pty: {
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
    recordPtyDataReceived('first', 8)
    ackPtyData('first', 5)
    let release!: () => void
    deliverPtyDataWithDeferredAck('first', 3, () => {
      release = takeCurrentTerminalDeliveryCredit()!
    })
    reconnect()
    release()
    expect(recovered).toEqual(['first', 'second'])
    expect(getProcessedPtyCharTotals()).toEqual({})
  } finally {
    stopTerminalDeliveryWatchdog()
    ptyWriteUnavailableHandlers.clear()
    vi.unstubAllGlobals()
  }
})
