import { afterEach, describe, expect, it, vi } from 'vitest'
import { setActiveSink, type TracerSink } from '../../observability/tracer'
import {
  recordCoalescedDurableCrashBreadcrumb,
  recordDurableCrashBreadcrumb
} from './durable-crash-breadcrumb'
import { recordFatalMainProcessError } from '../../startup/process-failure/main-process-error-guards'
import { attachProcessGoneMinidumpSignature } from '../process-exits/process-gone-minidump-attachment'
import { recordUpdaterLifecycle } from '../../updater/updater-lifecycle-diagnostics'

function createSpySink(): {
  sink: TracerSink
  pushed: unknown[]
  syncFlushes: number
  asyncFlushes: number
} {
  const pushed: unknown[] = []
  const state = {
    pushed,
    syncFlushes: 0,
    asyncFlushes: 0
  }
  const sink: TracerSink = {
    push(record: unknown) {
      state.pushed.push(record)
    },
    flush() {
      state.syncFlushes += 1
    },
    async flushAsync() {
      state.asyncFlushes += 1
    },
    close() {}
  }
  return {
    sink,
    get pushed() {
      return state.pushed
    },
    get syncFlushes() {
      return state.syncFlushes
    },
    get asyncFlushes() {
      return state.asyncFlushes
    }
  }
}

describe('durable crash breadcrumb flush modes', () => {
  afterEach(() => {
    setActiveSink(null)
    vi.restoreAllMocks()
  })

  it('drains asynchronously by default for durable and coalesced crash breadcrumbs', async () => {
    const spy = createSpySink()
    setActiveSink(spy.sink)

    recordDurableCrashBreadcrumb('renderer_hang_capture', { reason: 'unresponsive' })
    expect(spy.syncFlushes).toBe(0)
    expect(spy.asyncFlushes).toBe(1)

    // Allow the first async drain to settle before triggering the second.
    await Promise.resolve()
    await Promise.resolve()

    recordCoalescedDurableCrashBreadcrumb({
      name: 'self_tree_kill',
      coalesceKey: 'self-tree-kill-test',
      minIntervalMs: 30_000
    })
    expect(spy.syncFlushes).toBe(0)
    expect(spy.asyncFlushes).toBe(2)
    expect(spy.pushed).toHaveLength(2)
  })

  it('uses sync flush only for main_uncaught_exception and async drain for main_unhandled_rejection', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const spy = createSpySink()
    setActiveSink(spy.sink)

    recordFatalMainProcessError('main_unhandled_rejection', new Error('background rejection'))
    expect(spy.syncFlushes).toBe(0)
    expect(spy.asyncFlushes).toBe(1)

    recordFatalMainProcessError('main_uncaught_exception', new Error('fatal main fault'))
    expect(spy.syncFlushes).toBe(1)
    expect(spy.asyncFlushes).toBe(1)
  })

  it('drains asynchronously after attaching a process-gone minidump signature', async () => {
    const spy = createSpySink()
    setActiveSink(spy.sink)

    const store = {
      attachDetails: vi.fn(async () => null)
    }
    await attachProcessGoneMinidumpSignature(
      store,
      'report-1',
      1_700_000_000_000,
      'renderer',
      async () => ({
        filePath: '/tmp/fake.dmp',
        sizeBytes: 128,
        signature: {
          processType: 'renderer',
          exceptionCode: 11,
          annotations: {}
        }
      })
    )

    expect(spy.syncFlushes).toBe(0)
    expect(spy.asyncFlushes).toBe(1)
    expect(spy.pushed).toHaveLength(1)
  })

  it('flushes synchronously when a forced-exit boundary requests sync mode', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const spy = createSpySink()
    setActiveSink(spy.sink)

    recordUpdaterLifecycle('update_downloaded', { version: '1.0.0' })
    expect(spy.syncFlushes).toBe(0)
    expect(spy.asyncFlushes).toBe(1)

    recordUpdaterLifecycle(
      'install_exit_watchdog_fired',
      { timeoutMs: 8_000 },
      { level: 'warn', flushMode: 'sync' }
    )
    expect(spy.syncFlushes).toBe(1)
    expect(spy.asyncFlushes).toBe(1)
  })
})
