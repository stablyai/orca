import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { AGENT_CLI_UPDATE_RUN_TIMEOUT_MS } from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import {
  checkHostAgentCliUpdates,
  forgetHostAgentCliUpdates,
  runHostAgentCliUpdate,
  subscribeHostAgentCliUpdateEvents,
  useHostAgentCliUpdates,
  type HostAgentCliUpdates
} from './host-agent-cli-updates'
import {
  cliOffer,
  createFakeAgentCliHost,
  flushMicrotasks
} from './host-agent-cli-updates.test-fixture'

function mountStoreReader(hostId: string) {
  let latest!: HostAgentCliUpdates
  function Reader() {
    latest = useHostAgentCliUpdates(hostId)
    return null
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(<Reader />)
  })
  return {
    read: () => latest,
    unmount: () => {
      act(() => {
        renderer.unmount()
      })
    }
  }
}

describe('host-agent-cli-updates state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the failed row across mid-run empty checks on a not-yet-checked computer and settles on finish (STA-30021)', async () => {
    // Subcase A: lost-answer chat update fails on host -> keeps failed row and picks up the offered update.
    {
      const hostId = 'state-unchecked-fail'
      const host = createFakeAgentCliHost()
      const reader = mountStoreReader(hostId)
      host.setCheckReply({ updates: [], current: [] })

      let run!: Promise<boolean>
      await act(async () => {
        run = runHostAgentCliUpdate(hostId, host.client, 'antigravity')
        await flushMicrotasks()
      })
      await act(async () => {
        host.disconnect()
        host.rejectRun('antigravity', 'connection dropped')
        await run
        await flushMicrotasks()
      })

      // Mid-run reconnect check returns `{ updates: [], current: [] }` (`gate.lastRead === null`).
      await act(async () => {
        host.reconnect()
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity?.phase).toBe('failed')

      // Host finishes with failure: now offers antigravity update.
      host.setCheckReply({ updates: [cliOffer('antigravity')], current: [] })
      await act(async () => {
        host.emit({ type: 'agentCliUpdateFinished', agent: 'antigravity' })
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity?.phase).toBe('failed')
      expect(reader.read().updates.map((u) => u.agent)).toEqual(['antigravity'])

      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
    }

    // Subcase B: mid-run check is already in flight when agentCliUpdateFinished arrives, then succeeds.
    {
      const hostId = 'state-unchecked-inflight-race'
      const host = createFakeAgentCliHost()
      const reader = mountStoreReader(hostId)
      host.setCheckReply({ updates: [], current: [] })

      let run!: Promise<boolean>
      await act(async () => {
        run = runHostAgentCliUpdate(hostId, host.client, 'antigravity')
        await flushMicrotasks()
      })
      await act(async () => {
        host.disconnect()
        host.rejectRun('antigravity', 'connection dropped')
        await run
        await flushMicrotasks()
      })

      // Reconnect starts a mid-run check (held while in flight); finish event arrives mid-check
      // and queues a post-finish check (also held so we observe state right after Check #1).
      const heldMidRun = host.holdNextCheck()
      const heldPostFinish = host.holdNextCheck()
      await act(async () => {
        host.reconnect()
        await flushMicrotasks()
      })
      await act(async () => {
        host.emit({ type: 'agentCliUpdateFinished', agent: 'antigravity' })
        await flushMicrotasks()
      })
      // Mid-run check completes with empty arrays: because it was sent before the finish event,
      // it must preserve the failed row until the queued post-finish check answers.
      await act(async () => {
        heldMidRun.release({ updates: [], current: [] })
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity?.phase).toBe('failed')

      await act(async () => {
        heldPostFinish.release({ updates: [], current: ['antigravity'] })
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity).toBeUndefined()
      expect(reader.read().done.antigravity).toBeUndefined()

      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
    }

    // Subcase C: post-finish empty check (CLI uninstalled/unreadable) clears failed row without claiming done.
    {
      const hostId = 'state-unchecked-unreadable'
      const host = createFakeAgentCliHost()
      const reader = mountStoreReader(hostId)
      host.setCheckReply({ updates: [], current: [] })

      let run!: Promise<boolean>
      await act(async () => {
        run = runHostAgentCliUpdate(hostId, host.client, 'antigravity')
        await flushMicrotasks()
      })
      await act(async () => {
        host.rejectRun('antigravity', 'connection dropped')
        await run
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity?.phase).toBe('failed')

      await act(async () => {
        host.emit({ type: 'agentCliUpdateFinished', agent: 'antigravity' })
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity).toBeUndefined()
      expect(reader.read().done.antigravity).toBeUndefined()

      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
    }

    // Subcase D: legacy host omitting `current` still settles an unanswered row once not offered.
    {
      const hostId = 'state-legacy-no-current'
      const host = createFakeAgentCliHost()
      const reader = mountStoreReader(hostId)
      host.setCheckReply({ updates: [] })

      let run!: Promise<boolean>
      await act(async () => {
        run = runHostAgentCliUpdate(hostId, host.client, 'antigravity')
        await flushMicrotasks()
      })
      await act(async () => {
        host.rejectRun('antigravity', 'connection dropped')
        await run
        await flushMicrotasks()
      })
      expect(reader.read().runs.antigravity).toBeUndefined()

      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
    }
  })

  it('preserves done/failed state on event-first arrival and still reflects external updates after a chat update', async () => {
    const hostId = 'state-event-first-and-chat'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    host.setCheckReply({ updates: [cliOffer('claude', '1.0.0', '2.0.0')], current: [] })
    await act(async () => {
      await checkHostAgentCliUpdates(hostId, host.client)
    })

    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()
    host.setCheckReply({ updates: [], current: ['claude'] })
    let run!: Promise<boolean>
    await act(async () => {
      run = runHostAgentCliUpdate(hostId, host.client, 'claude')
      await flushMicrotasks()
    })
    await act(async () => {
      host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      await flushMicrotasks()
      host.resolveRun('claude', { ok: true })
      await run
      await flushMicrotasks()
    })
    expect(reader.read().done.claude).toBe('2.0.0')
    expect(reader.read().updated?.claude).toBe(true)
    stop()

    // Chat-card update runs while Edit computer is unmounted, then Edit computer opens and
    // another client finishes updating the same agent: must still apply the external check.
    host.setCheckReply({ updates: [cliOffer('codex', '1.0.0', '2.0.0')], current: [] })
    let chatRun!: Promise<boolean>
    await act(async () => {
      chatRun = runHostAgentCliUpdate(hostId, host.client, 'codex')
      await flushMicrotasks()
    })
    await act(async () => {
      host.resolveRun('codex', { ok: false, output: 'failed once' })
      await chatRun
      await flushMicrotasks()
    })
    expect(reader.read().runs.codex?.phase).toBe('failed')

    const stopAfterMount = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()
    host.setCheckReply({ updates: [], current: ['codex'] })
    await act(async () => {
      host.emit({ type: 'agentCliUpdateFinished', agent: 'codex' })
      await flushMicrotasks()
    })
    expect(reader.read().runs.codex).toBeUndefined()
    expect(reader.read().updates).toEqual([])

    stopAfterMount()
    reader.unmount()
    forgetHostAgentCliUpdates(hostId)
  })

  it('does not poison a retry run when the prior run had a failed post-answer check and delayed finish event', async () => {
    const hostId = 'state-retry-delayed-event'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    // Run 1 fails via RPC first, and its post-answer check fails.
    host.failNextCheck('transient check failure')
    let run1!: Promise<boolean>
    await act(async () => {
      run1 = runHostAgentCliUpdate(hostId, host.client, 'claude')
      await flushMicrotasks()
    })
    await act(async () => {
      host.resolveRun('claude', { ok: false, output: 'first try failed' })
      await run1
      await flushMicrotasks()
    })

    // User retries (Run 2) BEFORE Run 1's finish event arrives; Run 1's event retries check #1
    // (returning stale pre-Run-2 state) without marking Run 2 as already checked.
    host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
    let run2!: Promise<boolean>
    await act(async () => {
      run2 = runHostAgentCliUpdate(hostId, host.client, 'claude')
      await flushMicrotasks()
    })
    await act(async () => {
      host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      await flushMicrotasks()
    })

    // Edit computer unmounts before Run 2 finishes; Run 2's RPC answer must still trigger a check
    // and pick up codex's new update.
    stop()
    host.setCheckReply({ updates: [cliOffer('codex')], current: ['claude'] })
    await act(async () => {
      host.resolveRun('claude', { ok: true })
      await run2
      await flushMicrotasks()
    })
    expect(reader.read().updates.map((u) => u.agent)).toEqual(['codex'])

    reader.unmount()
    forgetHostAgentCliUpdates(hostId)
  })

  it('records done/updated when a late (>32m) RPC success arrives after agentCliUpdateFinished already cleared the timeout row', async () => {
    const hostId = 'state-late-success-after-event'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    host.setCheckReply({ updates: [cliOffer('claude', '1.0.0', '2.0.0')], current: [] })
    await act(async () => {
      await checkHostAgentCliUpdates(hostId, host.client)
    })

    let run!: Promise<boolean>
    await act(async () => {
      run = runHostAgentCliUpdate(hostId, host.client, 'claude')
      await flushMicrotasks()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
      await run
      await flushMicrotasks()
    })
    expect(reader.read().runs.claude?.phase).toBe('failed')

    // Finish event + check clears the timeout row first; late RPC success then lands `done`/`updated`.
    host.setCheckReply({ updates: [], current: ['claude'] })
    await act(async () => {
      host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      await flushMicrotasks()
    })
    expect(reader.read().runs.claude).toBeUndefined()

    await act(async () => {
      host.resolveRun('claude', { ok: true })
      await flushMicrotasks()
    })
    expect(reader.read().done.claude).toBe('2.0.0')
    expect(reader.read().updated?.claude).toBe(true)

    reader.unmount()
    forgetHostAgentCliUpdates(hostId)
  })

  it('retries a failed post-event check when the own-run RPC answer arrives', async () => {
    const hostId = 'state-failed-event-check-retry'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    await flushMicrotasks()

    let run!: Promise<boolean>
    await act(async () => {
      run = runHostAgentCliUpdate(hostId, host.client, 'claude')
      await flushMicrotasks()
    })

    host.failNextCheck('transient check error')
    host.setCheckReply({ updates: [cliOffer('codex')], current: ['claude'] })
    await act(async () => {
      host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      await flushMicrotasks()
      host.resolveRun('claude', { ok: true })
      await run
      await flushMicrotasks()
    })
    expect(reader.read().updates.map((u) => u.agent)).toEqual(['codex'])

    stop()
    reader.unmount()
    forgetHostAgentCliUpdates(hostId)
  })
})

it.each(['event first', 'in flight', 'reply first', 'late answer'])(
  'keeps a newer offer after updating to the original target (%s)',
  async (order) => {
    vi.useFakeTimers()
    const hostId = order
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    const newer = cliOffer('claude', '2.0.0', '3.0.0')
    try {
      await act(async () => {
        host.setCheckReply({ updates: [cliOffer('claude', '1.0.0', '2.0.0')], current: [] })
        await checkHostAgentCliUpdates(hostId, host.client)
        const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
        await flushMicrotasks()
        if (order === 'late answer') {
          await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
        }
        host.setCheckReply({ updates: [newer], current: [] })
        const held = order === 'in flight' ? host.holdNextCheck() : null
        const finish = () => host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
        if (order !== 'reply first') {
          finish()
          await flushMicrotasks()
        }
        host.resolveRun('claude', { ok: true })
        await run
        await flushMicrotasks()
        if (order === 'reply first') {
          finish()
        }
        held?.release()
        await flushMicrotasks()
      })
      expect(reader.read().updates).toEqual([newer])
      expect(reader.read().done.claude).toBe('2.0.0')
      expect(reader.read().updated?.claude).toBeUndefined()
      expect(reader.read().runs.claude).toBeUndefined()
    } finally {
      stop()
      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
      vi.useRealTimers()
    }
  }
)
