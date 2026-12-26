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

  // #72803: a late reply must not release the retry's subscription or keep it alive forever.
  it('follows only the retry until its recovery deadline', async () => {
    const id = 'retry-recovery'
    const host = createFakeAgentCliHost()
    try {
      const first = runHostAgentCliUpdate(id, host.client, 'codex')
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
      await first
      host.emit({ type: 'agentCliUpdateFinished', agent: 'codex' })
      await flushMicrotasks()
      expect(host.wireSubscriberCount()).toBe(0)

      const retry = runHostAgentCliUpdate(id, host.client, 'codex')
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
      await retry
      host.resolveRun('codex', { ok: true })
      await flushMicrotasks()
      expect(host.wireSubscriberCount()).toBe(1)

      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
      expect(host.wireSubscriberCount()).toBe(0)
    } finally {
      forgetHostAgentCliUpdates(id)
    }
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
})
