import { expect, it, vi } from 'vitest'
import { takeCurrentTerminalDeliveryCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { useAppStore } from '@/store/index'
import { ptyDataHandlers } from '../shutdown/pty-shutdown-data-suspension'
import { registerTerminalPaneRecoveryInstance } from '../../render-health/recovery/terminal-pane-recovery'
import { reattachAfterBackendRestart } from '../../pty-connection/reattach/reattach-after-backend-restart'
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
  let reset!: (restarted?: boolean) => void
  let droppedInput!: (ids: string[]) => void
  const acks: number[] = []
  const report = Promise.withResolvers<{ inFlightTotalChars: number; msSinceLastAck: null }>()
  let reported = false
  let reconnect!: () => void
  const subscribe = (): (() => void) => () => {}
  const remounts: { tabId: string; trigger: string; reason: string }[] = []
  const prevState = useAppStore.getState()
  const now = Date.now()
  const tab = (
    id: string,
    ptyId: string | null,
    extra: Partial<{
      recovery: {
        attemptedAt: number[]
        generation: number
        outcome: 'failed'
        startedAt: number
        reason: 'input-undeliverable' | 'spawn-left-pane-unbound'
        tabGeneration: number
      }
    }> = {}
  ) => ({
    id,
    ptyId,
    worktreeId: 'wt-1',
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: now,
    generation: 1,
    ...extra
  })
  useAppStore.setState({
    tabsByWorktree: {
      'wt-1': [
        tab('tab-failed', 'first', {
          recovery: {
            attemptedAt: [now - 3000, now - 2000, now],
            generation: 1,
            outcome: 'failed',
            startedAt: now,
            reason: 'input-undeliverable',
            tabGeneration: 1
          }
        }),
        tab('tab-unbound-failed', null, {
          recovery: {
            attemptedAt: [now],
            generation: 1,
            outcome: 'failed',
            startedAt: now,
            reason: 'spawn-left-pane-unbound',
            tabGeneration: 1
          }
        }),
        tab('tab-remote', 'remote:env-1@@term-1'),
        tab('tab-ssh', 'ssh:box@@pty-1'),
        tab('tab-ended', null),
        tab('tab-starting', null),
        tab('tab-split', 'dead'),
        tab('tab-same-shell', 'kept'),
        tab('tab-other-shell', 'replaced')
      ]
    },
    ptyIdsByTabId: {
      'tab-failed': ['first'],
      'tab-unbound-failed': [],
      'tab-remote': ['remote:env-1@@term-1'],
      'tab-ssh': ['ssh:box@@pty-1'],
      'tab-ended': [],
      'tab-starting': [],
      'tab-split': ['dead', 'alive'],
      'tab-same-shell': ['kept'],
      'tab-other-shell': ['kept-sibling', 'replaced']
    },
    remountTerminalTabForRecovery: (tabId, request) => {
      remounts.push({
        tabId,
        trigger: request?.trigger ?? '',
        reason: request?.reason ?? ''
      })
      return { remounted: true, generation: 2 }
    }
  })
  const instances = [
    registerTerminalPaneRecoveryInstance('tab-failed', '11111111-1111-4111-8111-111111111111'),
    registerTerminalPaneRecoveryInstance(
      'tab-unbound-failed',
      '77777777-7777-4777-8777-777777777777'
    ),
    registerTerminalPaneRecoveryInstance('tab-remote', '22222222-2222-4222-8222-222222222222'),
    registerTerminalPaneRecoveryInstance('tab-ssh', '33333333-3333-4333-8333-333333333333'),
    registerTerminalPaneRecoveryInstance('tab-ended', '44444444-4444-4444-8444-444444444444'),
    registerTerminalPaneRecoveryInstance('tab-starting', '55555555-5555-4555-8555-555555555555'),
    registerTerminalPaneRecoveryInstance('tab-split', '66666666-6666-4666-8666-666666666666'),
    registerTerminalPaneRecoveryInstance('tab-split', '88888888-8888-4888-8888-888888888888')
  ]
  instances[5].setHostReconnectGuard(() => true)
  // First split pane is still connecting; the settled sibling still recovers the split tab.
  instances[6].setHostReconnectGuard(() => true)
  for (const [tabId, ptyId, leafId] of [
    ['tab-same-shell', 'kept', '99999999-9999-4999-8999-999999999999'],
    ['tab-other-shell', 'kept-sibling', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
    ['tab-other-shell', 'replaced', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
  ]) {
    const instance = registerTerminalPaneRecoveryInstance(tabId, leafId)
    const transport = { getPtyId: () => ptyId, isConnected: () => true }
    const session = {
      pane: { id: 1, terminal: { cols: 80, rows: 24 } },
      deps: { tabId, paneTransportsRef: { current: new Map([[1, transport]]) }, isVisibleRef: {} },
      transport,
      remotePtyIncarnationId: 'shell-1',
      reattachDeferral: { begin() {}, finish() {} },
      hiddenRestore: {},
      rendererSequence: { seqFor: () => 5 },
      shouldDeclareHiddenAtSpawn: () => false,
      registerSideEffectFactConsumerForPty() {},
      forwardPtyResize() {}
    }
    instance.setReattachInPlace(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the attach reads.
      reattachAfterBackendRestart(session as never)
    )
    instances.push(instance)
  }
  const probed: string[] = []
  vi.stubGlobal('window', {
    api: {
      pty: {
        onDeliveryReset(listener: (restarted?: boolean) => void) {
          reset = listener
          return () => {}
        },
        onDroppedReconnectInput(listener: (ids: string[]) => void) {
          droppedInput = listener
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
        hasPty: async (id: string) => {
          probed.push(id)
          return id === 'first' || id === 'alive'
        },
        spawn: async ({ sessionId }: { sessionId: string }) => ({
          id: sessionId,
          incarnationId: sessionId === 'replaced' ? 'shell-2' : 'shell-1',
          snapshotSeq: 5
        }),
        declarePendingPaneSerializer: async () => null,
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
    // First port open reports lost keys without resetting totals.
    droppedInput(['first'])
    expect(getProcessedPtyCharTotals()).toEqual({ first: 100_000 })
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
    reset(true)
    reconnect()
    // Closing the first split pane before the refused sibling answers must not drop the rebuild.
    instances.at(-2)!.unregister()
    await vi.advanceTimersByTimeAsync(0)
    expect(acks).toEqual([100_000, 8_000])
    expect(probed).toEqual(['first', 'dead', 'alive'])
    expect(remounts).toEqual([
      {
        tabId: 'tab-unbound-failed',
        trigger: 'backend-restarted',
        reason: 'spawn-left-pane-unbound'
      },
      { tabId: 'tab-failed', trigger: 'backend-restarted', reason: 'input-undeliverable' },
      {
        tabId: 'tab-other-shell',
        trigger: 'backend-restarted',
        reason: 'spawn-left-pane-unbound'
      },
      { tabId: 'tab-split', trigger: 'backend-restarted', reason: 'input-undeliverable' }
    ])
    expect(getProcessedPtyCharTotals()).toEqual({})
  } finally {
    instances.forEach((i) => i.unregister())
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
  vi.doMock(
    '../../../../../../shared/backend/desktop-core-owner-switch',
    async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      ORCA_DESKTOP_CORE_OWNER_IS_BACKEND: true
    })
  )
  vi.doMock('../../../../../../preload/backend/acquire-backend-port', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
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
  const { BACKEND_DOCUMENT_IPC_ARGUMENT } =
    await import('#shared/backend/desktop-core-owner-switch')
  process.argv.push(BACKEND_DOCUMENT_IPC_ARGUMENT)
  const { ptyApi } = await import('../../../../../../preload/api/terminal/pty-bridge')
  const dispatcher = await import('./pty-dispatcher')
  const models = await import('./pty-model-restore-channel')
  const handlers = await import('../shutdown/pty-shutdown-data-suspension')
  const watchdog = await import('./terminal-delivery-watchdog')
  const credit = await import('./terminal-pty-ack-gate')
  vi.stubGlobal('window', { api: { pty: ptyApi } })
  const restores: string[] = []
  const droppedBatches: string[][] = []
  const unregister = models.registerPtyModelRestoreNeededHandler('a', (event) =>
    restores.push(event.reason)
  )
  const unregisterDropped = ptyApi.onDroppedReconnectInput?.((ids) => droppedBatches.push(ids))
  try {
    dispatcher.ensurePtyDispatcher()
    handlers.ptyDataHandlers.set('a', () => {})
    watchdog.recordPtyDataReceived('a', 100_000)
    credit.ackPtyData('a', 100_000)
    ptyApi.write('a', 'before-first-open', 'driving')
    await vi.advanceTimersByTimeAsync(0)
    expect(droppedBatches).toEqual([['a']])
    expect(credit.getProcessedPtyCharTotals()).toEqual({ a: 100_000 })
    expect(watchdog.getTerminalDeliveryWatchdogDiagnostics().receivedCharsByPty).toEqual({
      a: 100_000
    })
    ports[0].dispatchEvent(new Event('close'))
    ptyApi.write('a', 'during-gap', 'driving')
    expect(ports).toHaveLength(1)
    expect(restores).toEqual([])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ports).toHaveLength(2)
    expect(droppedBatches).toEqual([['a'], ['a']])
    expect(restores).toEqual(['delivery-heal'])
    expect(frames[1]).toEqual([{ t: 'pty', c: 'pty:rendererDispatcherReady' }])
    expect(credit.getProcessedPtyCharTotals()).toEqual({})
    expect(watchdog.getTerminalDeliveryWatchdogDiagnostics().receivedCharsByPty).toEqual({})
    handlers.ptyDataHandlers.delete('a')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(frames[1]).toHaveLength(1)
    ports[1].dispatchEvent(new MessageEvent('message', { data: { ping: '1' } }))
    ports[1].dispatchEvent(new Event('close'))
    await vi.advanceTimersByTimeAsync(0)
    ports[2].dispatchEvent(new Event('close'))
    await vi.advanceTimersByTimeAsync(0)
    expect(ports).toHaveLength(3)
  } finally {
    process.argv.pop()
    unregisterDropped?.()
    unregister()
    watchdog.stopTerminalDeliveryWatchdog()
    handlers.ptyDataHandlers.delete('a')
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
