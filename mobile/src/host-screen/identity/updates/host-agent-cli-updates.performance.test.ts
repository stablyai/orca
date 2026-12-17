import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_CLI_UPDATE_RUN_TIMEOUT_MS } from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import {
  checkHostAgentCliUpdates,
  forgetHostAgentCliUpdates,
  runHostAgentCliUpdate,
  subscribeHostAgentCliUpdateEvents
} from './host-agent-cli-updates'
import {
  cliOffer,
  createFakeAgentCliHost,
  flushMicrotasks
} from './host-agent-cli-updates.test-fixture'

// #71362 (STA-30018, STA-30020): each manual phone Update triggered two full host
// `agentCliUpdate.check` RPCs (one from the RPC answer, one from `agentCliUpdateFinished`),
// and a lost-answer update that failed kept `followLostRuns` subscribed forever, forcing full
// checks on every later reconnect and unrelated CLI finish.
describe('host-agent-cli-updates RPC and subscription contracts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs 1 post-update check when RPC success arrives before agentCliUpdateFinished (STA-30018)', async () => {
    const hostId = 'perf-rpc-first-ok'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [], current: ['claude'] })
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.resolveRun('claude', { ok: true })
    await flushMicrotasks()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await run
    await flushMicrotasks()

    expect(host.getCheckCount()).toBe(1)
    stop()
    forgetHostAgentCliUpdates(hostId)
  })

  it('runs 1 post-update check when agentCliUpdateFinished arrives before RPC success (STA-30018)', async () => {
    const hostId = 'perf-event-first-ok'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [], current: ['claude'] })
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await flushMicrotasks()
    host.resolveRun('claude', { ok: true })
    await run
    await flushMicrotasks()

    expect(host.getCheckCount()).toBe(1)
    stop()
    forgetHostAgentCliUpdates(hostId)
  })

  it('runs 1 post-update check when RPC failure arrives before agentCliUpdateFinished (STA-30018)', async () => {
    const hostId = 'perf-rpc-first-fail'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.resolveRun('claude', { ok: false, output: 'npm ERR!' })
    await flushMicrotasks()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await run
    await flushMicrotasks()

    expect(host.getCheckCount()).toBe(1)
    stop()
    forgetHostAgentCliUpdates(hostId)
  })

  it('runs 1 post-update check when agentCliUpdateFinished arrives before RPC failure (STA-30018)', async () => {
    const hostId = 'perf-event-first-fail'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await flushMicrotasks()
    host.resolveRun('claude', { ok: false, output: 'npm ERR!' })
    await run
    await flushMicrotasks()

    expect(host.getCheckCount()).toBe(1)
    stop()
    forgetHostAgentCliUpdates(hostId)
  })

  it('coalesces Update all and retries without swallowing newer or external finishes (STA-30018)', async () => {
    const hostId = 'perf-update-all-and-retry'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude'), cliOffer('codex')], current: [] })
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()
    await checkHostAgentCliUpdates(hostId, host.client)
    host.resetCheckCount()

    const claudeRun = runHostAgentCliUpdate(hostId, host.client, 'claude')
    const codexRun = runHostAgentCliUpdate(hostId, host.client, 'codex')
    await flushMicrotasks()

    const held = host.holdNextCheck()
    host.resolveRun('claude', { ok: false, output: 'transient error' })
    await flushMicrotasks()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await claudeRun

    // While claude's check is in flight, codex finishes (event before RPC).
    host.emit({ type: 'agentCliUpdateFinished', agent: 'codex' })
    await flushMicrotasks()
    host.resolveRun('codex', { ok: true })
    await codexRun

    held.release({ updates: [cliOffer('claude')], current: ['codex'] })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(2)

    // Immediate retry of claude gets its own 1 check (not 0 and not 2).
    host.resetCheckCount()
    const retryRun = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.resolveRun('claude', { ok: true })
    await flushMicrotasks()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await retryRun
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)

    // External client finishes claude again right afterwards: still triggers 1 check.
    host.resetCheckCount()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)

    stop()
    forgetHostAgentCliUpdates(hostId)
  })

  it('deduplicates a finish event across Edit computer and followLostRuns (STA-30018)', async () => {
    const hostId = 'perf-lost-plus-screen'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.rejectRun('claude', 'network lost')
    await run
    await flushMicrotasks()
    host.resetCheckCount()

    host.setCheckReply({ updates: [], current: ['claude'] })
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)

    stop()
    forgetHostAgentCliUpdates(hostId)
  })

  it('does not fire a duplicate check on initial ready when markUnanswered opens a fresh stream on a live client', async () => {
    const hostId = 'perf-fresh-lost-stream-ready'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    // RPC fails while client stays connected and no Edit computer stream is open yet.
    host.rejectRun('claude', 'transient rpc drop')
    await run
    await flushMicrotasks()

    // Initial markUnanswered check runs once; the fresh stream's initial `ready` must not run a 2nd check.
    expect(host.getCheckCount()).toBe(1)
    expect(host.wireSubscriberCount()).toBe(1)

    forgetHostAgentCliUpdates(hostId)
  })

  it('unsubscribes followLostRuns once a failed lost-answer update finishes, stays subscribed if post-finish check fails, and ignores unrelated CLIs (STA-30020)', async () => {
    const hostId = 'perf-lost-failed-cleanup'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.rejectRun('claude', 'connection dropped')
    await run
    await flushMicrotasks()
    host.resetCheckCount()

    // Unrelated CLI finish while claude is unanswered triggers 0 checks.
    host.emit({ type: 'agentCliUpdateFinished', agent: 'codex' })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(0)

    // Post-finish check fails transiently -> followLostRuns stays subscribed to retry on reconnect.
    host.failNextCheck('transient network hiccup')
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)
    expect(host.wireSubscriberCount()).toBe(1)

    // Reconnect check succeeds with claude still offered -> settles unanswered and unsubscribes.
    host.resetCheckCount()
    host.reconnect()
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)
    expect(host.wireSubscriberCount()).toBe(0)

    // Later reconnects and unrelated finishes trigger 0 checks.
    host.resetCheckCount()
    host.reconnect()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'grok' })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(0)
    expect(host.wireSubscriberCount()).toBe(0)

    forgetHostAgentCliUpdates(hostId)
  })

  it('expires an unanswered run whose finish event was missed offline once the max updater ceiling passes (STA-30020)', async () => {
    const hostId = 'perf-lost-offline-expire'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    host.disconnect()
    host.rejectRun('claude', 'offline')
    await run
    await flushMicrotasks()

    vi.advanceTimersByTime(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
    host.resetCheckCount()
    host.reconnect()
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)
    expect(host.wireSubscriberCount()).toBe(0)

    host.resetCheckCount()
    host.reconnect()
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(0)

    forgetHostAgentCliUpdates(hostId)
  })

  it('does not re-subscribe followLostRuns when a late (>32m) RPC drops after post-finish settlement (STA-30020)', async () => {
    const hostId = 'perf-late-drop-after-settle'
    const host = createFakeAgentCliHost()
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })

    const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
    await flushMicrotasks()
    // Hit the 32m client ceiling -> enters late/unanswered state without premature expiry.
    await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
    await run
    await flushMicrotasks()
    expect(host.wireSubscriberCount()).toBe(1)

    // Host finishes with failure -> settles unanswered and unsubscribes.
    host.resetCheckCount()
    host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(1)
    expect(host.wireSubscriberCount()).toBe(0)

    // The timed-out RPC finally rejects (`answered: false`) -> must NOT resurrect followLostRuns or check again.
    host.resetCheckCount()
    host.rejectRun('claude', 'transport closed')
    await flushMicrotasks()
    expect(host.getCheckCount()).toBe(0)
    expect(host.wireSubscriberCount()).toBe(0)

    forgetHostAgentCliUpdates(hostId)
  })

  it('does not leak followLostRuns or dispatch queued runs after forgetHostAgentCliUpdates', async () => {
    const hostId = 'perf-forget-in-flight'
    const host = createFakeAgentCliHost()
    // Fill all 3 slots, plus a 4th queued run.
    const runs = [
      runHostAgentCliUpdate(hostId, host.client, 'claude'),
      runHostAgentCliUpdate(hostId, host.client, 'codex'),
      runHostAgentCliUpdate(hostId, host.client, 'grok'),
      runHostAgentCliUpdate(hostId, host.client, 'opencode')
    ]
    await flushMicrotasks()
    expect(host.getRunRequestCount()).toBe(3)

    // Remove the host while 3 runs are in flight and 1 is queued.
    forgetHostAgentCliUpdates(hostId)
    host.rejectRun('claude', 'host removed')
    host.rejectRun('codex', 'host removed')
    host.rejectRun('grok', 'host removed')
    await Promise.all(runs)
    await flushMicrotasks()

    // Queued 4th run was never dispatched and no lost-run stream was subscribed.
    expect(host.getRunRequestCount()).toBe(3)
    expect(host.wireSubscriberCount()).toBe(0)
    expect(host.getCheckCount()).toBe(0)
  })

  async function verifySharedFailure(
    schedule: (finish: () => void, answer: () => Promise<void>) => Promise<void>
  ) {
    const host = createFakeAgentCliHost()
    const observer = createFakeAgentCliHost()
    const stop = subscribeHostAgentCliUpdateEvents('owner', host.client)
    const other = subscribeHostAgentCliUpdateEvents('observer', observer.client)
    const finish = () => {
      const event = { type: 'agentCliUpdateFinished', agent: 'claude' }
      host.emit(event)
      observer.emit(event)
    }
    try {
      const held = host.holdNextCheck()
      const run = runHostAgentCliUpdate('owner', host.client, 'claude')
      await flushMicrotasks()
      await schedule(finish, async () => {
        host.resolveRun('claude', { ok: true })
        await run
      })
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(1)
      host.failNextCheck()
      held.fail()
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(2)
      expect(observer.getCheckCount()).toBe(1)
      finish()
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(3)
      expect(observer.getCheckCount()).toBe(2)
    } finally {
      stop()
      other()
      forgetHostAgentCliUpdates('owner')
      forgetHostAgentCliUpdates('observer')
    }
  }

  it('retries a failed finish check once when the answer joined it', async () => {
    await verifySharedFailure(async (finish, answer) => {
      finish()
      await flushMicrotasks()
      await answer()
    })
  })

  it('retries a failed answer check once when the finish joined it', async () => {
    await verifySharedFailure(async (finish, answer) => {
      await answer()
      finish()
    })
  })

  it('reads a deferred finish on a lost answer without leaving a follower', async () => {
    const id = 'lost-after-event'
    const host = createFakeAgentCliHost()
    const stop = subscribeHostAgentCliUpdateEvents(id, host.client)
    try {
      host.setCheckReply({ updates: [], current: ['claude'] })
      const run = runHostAgentCliUpdate(id, host.client, 'claude')
      await flushMicrotasks()
      host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(0)
      host.rejectRun('claude')
      await run
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(1)
      stop()
      await flushMicrotasks()
      expect(host.wireSubscriberCount()).toBe(0)
    } finally {
      stop()
      forgetHostAgentCliUpdates(id)
    }
  })
  it('does not issue a third check when a late answer follows a failed recovery retry', async () => {
    const id = 'late-after-retry'
    const host = createFakeAgentCliHost()
    const stop = subscribeHostAgentCliUpdateEvents(id, host.client)
    try {
      const run = runHostAgentCliUpdate(id, host.client, 'claude')
      await flushMicrotasks()
      host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      const first = host.holdNextCheck()
      host.failNextCheck()
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
      await run
      first.fail()
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(2)
      host.resolveRun('claude', { ok: true })
      await flushMicrotasks()
      expect(host.getCheckCount()).toBe(2)
    } finally {
      stop()
      forgetHostAgentCliUpdates(id)
    }
  })
})
