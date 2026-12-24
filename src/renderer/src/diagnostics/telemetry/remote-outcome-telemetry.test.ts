import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTransport
} from '../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { runRemoteServerUpdate } from '../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const tracked: { name: string; props: Record<string, unknown> }[] = []
vi.mock('./telemetry', () => ({
  track: (name: string, props: Record<string, unknown>) => {
    tracked.push({ name, props })
  }
}))

import {
  classifyRemoteServerUpdateErrorReason,
  createRemoteBrowserRecoveryTracker,
  createRemoteServerUpdateObserver,
  recordRemoteUploadOutcome,
  remoteUploadRefusalCategory,
  stagedUploadTelemetry
} from './remote-outcome-telemetry'

const entry = (patch: Partial<RemoteServerUpdateEntry> = {}): RemoteServerUpdateEntry => ({
  environmentId: 'env-1',
  name: 'server',
  phase: 'available',
  currentVersion: '1.0.0',
  targetVersion: '1.1.0',
  progress: null,
  runtimeId: 'rt-1',
  liveTabCount: 0,
  liveLeafCount: 0,
  support: { installMode: 'supervised-headless-serve', automatic: true, reason: 'available' },
  error: null,
  ...patch
})

const baseTransport = (): RemoteServerUpdateTransport => ({
  getRuntimeStatus: vi.fn(),
  getUpdaterStatus: vi.fn(),
  check: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  wait: vi.fn(),
  describeError: (e) => String(e),
  updateManaged: vi.fn(async () => ({
    outcome: 'deferred' as const,
    candidateVersion: '1.1.0',
    code: 'orcad_update_terminals_running',
    reason: 'busy'
  })),
  describeManagedOutcome: (r) => r.reason
})

describe('remote-outcome-telemetry', () => {
  beforeEach(() => {
    tracked.length = 0
  })

  it.each(['available', 'downloaded', 'managed'])('classifies a rejected %s run', async (state) => {
    const managedOverSsh = state === 'managed'
    const row = entry({ managedOverSsh })
    const base = baseTransport()
    const snapshot = (state: string) => ({
      runtimeId: row.runtimeId,
      status: { state, version: row.targetVersion }
    })
    base.check = vi.fn().mockResolvedValue(snapshot(state))
    base.getUpdaterStatus = vi.fn().mockResolvedValue(snapshot('downloaded'))
    base.install = base.getManagedStatus = vi.fn().mockRejectedValue(new Error('boom'))
    const obs = createRemoteServerUpdateObserver(row, base)
    const run = runRemoteServerUpdate(row, obs.transport, obs.noteProgress)
    expect((await obs.watch(run, () => true)).error).toContain('boom')
    expect(tracked.map((t) => t.props.reason)).toEqual([
      managedOverSsh ? 'managed_check_failed' : 'install_failed'
    ])
  })

  it('leaves managed dispatch to main and guards unknown reasons', async () => {
    const obs = createRemoteServerUpdateObserver(entry({ managedOverSsh: true }), baseTransport())
    await obs.transport.updateManaged!('env-1')
    await obs.watch(Promise.resolve(entry({ phase: 'updated' })), () => true)
    expect(tracked).toEqual([])
    const missing = { code: 'method_not_found', message: 'Unknown method: x' }
    expect(classifyRemoteServerUpdateErrorReason(missing, 'available', false)).toBe(
      'status_unavailable'
    )
    for (const msg of ['remote_update_policy_blocked', 'constructor', 123]) {
      const err = Object.assign(new Error('failure'), { message: msg })
      expect(classifyRemoteServerUpdateErrorReason(err, 'available', false)).toBe('other')
    }
    expect(remoteUploadRefusalCategory('constructor')).toBe('skipped')
  })

  it('tracks remote browser reconnect same-page vs page-changed, definitive stops, and reset silence', () => {
    const keys: string[] = []
    const t = createRemoteBrowserRecoveryTracker((k) => keys.push(k))

    // Initial open and drop before live emit nothing.
    t.onDrop()
    t.onBudgetExhausted()
    t.onReady('page-1')
    expect(keys).toEqual([])

    // Live drop -> same page ready = browser_ok.
    t.onDrop()
    t.onReady('page-1')
    // Live drop -> different page ready = browser_page_changed.
    t.onDrop()
    t.onReady('page-2')
    // Live drop -> forbidden stop = browser_refused (and subsequent stop ignored).
    t.onDrop()
    t.onStopped(
      new RuntimeRpcCallError({ id: '1', ok: false, error: { code: 'forbidden', message: 'no' } })
    )
    t.onBudgetExhausted()
    // Live drop -> reset (dispose/resize/abandon) stays silent.
    t.onReady('page-3')
    t.onDrop()
    t.reset()
    t.onPageMissing()

    expect(keys).toEqual(['browser_ok', 'browser_page_changed', 'browser_refused'])
  })

  it('records disjoint initial vs retry upload outcomes and ignores cancelled/non-current requests', () => {
    recordRemoteUploadOutcome(false, remoteUploadRefusalCategory('over-limit'))
    const r1 = stagedUploadTelemetry.begin('req-1', undefined)
    stagedUploadTelemetry.failed(
      true,
      r1,
      { status: 'failed', unreachable: true },
      'transfer_failed'
    )
    stagedUploadTelemetry.end('req-1')

    // Retry from failed state succeeds; cancelled/non-current request stays silent.
    const r2 = stagedUploadTelemetry.begin('req-2', 'failed')
    stagedUploadTelemetry.ok(true, r2)
    stagedUploadTelemetry.ok(false, r2)
    stagedUploadTelemetry.end('req-2')

    // Stalled retry request records upload_retry_stalled.
    stagedUploadTelemetry.begin('req-3', 'failed')
    stagedUploadTelemetry.stalled(true, { status: 'uploading', requestId: 'req-3' })
    stagedUploadTelemetry.stalled(true, { status: 'failed' })
    stagedUploadTelemetry.stalled(false, { status: 'uploading', requestId: 'req-3' })
    stagedUploadTelemetry.end('req-3')

    expect(tracked.map((e) => e.props.key)).toEqual([
      'upload_initial_over_limit',
      'upload_held',
      'upload_retry_ok',
      'upload_retry_stalled'
    ])
  })
})
