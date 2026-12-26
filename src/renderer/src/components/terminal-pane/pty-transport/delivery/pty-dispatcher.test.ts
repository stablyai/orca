import { expect, it, vi } from 'vitest'
import { takeCurrentTerminalDeliveryCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { useAppStore } from '@/store/index'
import { ptyDataHandlers } from '../shutdown/pty-shutdown-data-suspension'
import { registerTerminalPaneRecoveryInstance } from '../../render-health/recovery/terminal-pane-recovery'
import { ensurePtyDispatcher } from './pty-dispatcher'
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
  const remounts: { tabId: string; trigger: string; reason: string }[] = []
  const prevState = useAppStore.getState()
  const now = Date.now()
  useAppStore.setState({
    tabsByWorktree: {
      'wt-1': [
        {
          id: 'tab-failed',
          ptyId: 'first',
          worktreeId: 'wt-1',
          title: 'shell',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: now,
          generation: 1,
          recovery: {
            attemptedAt: [now],
            generation: 1,
            outcome: 'failed',
            startedAt: now,
            reason: 'input-undeliverable',
            tabGeneration: 1
          }
        }
      ]
    },
    ptyIdsByTabId: { 'tab-failed': ['first'] },
    remountTerminalTabForRecovery: (tabId, request) => {
      remounts.push({
        tabId,
        trigger: request?.trigger ?? '',
        reason: request?.reason ?? ''
      })
      return { remounted: true, generation: 2 }
    }
  })
  const instance = registerTerminalPaneRecoveryInstance(
    'tab-failed',
    '11111111-1111-4111-8111-111111111111'
  )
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
        takeDroppedReconnectInputPtyIds: () => [],
        hasPty: async () => true,
        onData: subscribe,
        onReplay: subscribe,
        onExit: subscribe
      }
    }
  })
  try {
    ensurePtyDispatcher()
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
    expect(remounts).toEqual([])
    recordPtyDataReceived('first', 8_000)
    recordPtyDataReceived('first', 8_000)
    ackPtyData('first', 8_000)
    await Promise.resolve()
    expect(acks).toEqual([100_000, 8_000])
    ackPtyData('first', 8_000)
    reset()
    reconnect()
    await vi.advanceTimersByTimeAsync(0)
    expect(acks).toEqual([100_000, 8_000])
    expect(remounts).toEqual([
      { tabId: 'tab-failed', trigger: 'host-evidence', reason: 'input-undeliverable' }
    ])
    expect(getProcessedPtyCharTotals()).toEqual({})
  } finally {
    instance.unregister()
    useAppStore.setState(prevState)
    stopTerminalDeliveryWatchdog()
    ptyDataHandlers.delete('first')
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('reacquires a lost document port on the attached pane’s watchdog tick without replaying credit', async () => {
  vi.resetModules()
  vi.useFakeTimers()
  const ports: EventTarget[] = []
  const frames: unknown[][] = []
  vi.doMock('electron', () => ({ ipcRenderer: { on() {} } }))
  vi.doMock('../../../../../../shared/backend/desktop-core-owner-switch', () => ({
    ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  vi.doMock('../../../../../../preload/backend/acquire-backend-port', () => ({
    acquireBackendPort: async () => {
      const sent: unknown[] = []
      const port = Object.assign(new EventTarget(), {
        start() {},
        close() {},
        postMessage: (frame: unknown) => sent.push(frame)
      })
      ports.push(port)
      frames.push(sent)
      return { port, incarnation: 'same' }
    }
  }))
  const { ptyApi } = await import('../../../../../../preload/api/terminal/pty-bridge')
  const dispatcher = await import('./pty-dispatcher')
  const models = await import('./pty-model-restore-channel')
  const handlers = await import('../shutdown/pty-shutdown-data-suspension')
  const watchdog = await import('./terminal-delivery-watchdog')
  const credit = await import('./terminal-pty-ack-gate')
  vi.stubGlobal('window', { api: { pty: ptyApi } })
  const restores: string[] = []
  const unregister = models.registerPtyModelRestoreNeededHandler('a', (event) =>
    restores.push(event.reason)
  )
  try {
    dispatcher.ensurePtyDispatcher()
    await vi.advanceTimersByTimeAsync(0)
    handlers.ptyDataHandlers.set('a', () => {})
    watchdog.recordPtyDataReceived('a', 100_000)
    credit.ackPtyData('a', 100_000)
    ports[0].dispatchEvent(new Event('close'))
    expect(ports).toHaveLength(1)
    expect(restores).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ports).toHaveLength(2)
    expect(restores).toEqual(['delivery-heal'])
    expect(frames[1]).toEqual([{ t: 'pty', c: 'pty:rendererDispatcherReady' }])
    expect(credit.getProcessedPtyCharTotals()).toEqual({})
    expect(watchdog.getTerminalDeliveryWatchdogDiagnostics().receivedCharsByPty).toEqual({})
    handlers.ptyDataHandlers.delete('a')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(frames[1]).toHaveLength(1)
  } finally {
    unregister()
    watchdog.stopTerminalDeliveryWatchdog()
    handlers.ptyDataHandlers.delete('a')
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
