import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { AGENT_CLI_UPDATE_RUN_TIMEOUT_MS } from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import {
  checkHostAgentCliUpdates,
  dismissHostAgentCliOutcome,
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
    // A recovered offer can coexist with an unknown outcome.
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
      expect(reader.read().runs.antigravity).toBeUndefined()
      expect(reader.read().unknown.antigravity).toBeDefined()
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
      expect(reader.read().unknown.antigravity).toBeDefined()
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
      expect(reader.read().unknown.antigravity).toBeDefined()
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
      expect(reader.read().unknown.antigravity).toBeDefined()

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
    expect(reader.read().unknown.claude).toBeDefined()

    await act(async () => {
      host.resolveRun('claude', { ok: true })
      await flushMicrotasks()
    })
    expect(reader.read().done.claude).toBe('2.0.0')
    expect(reader.read().updated?.claude).toBe(true)
    expect(reader.read().unknown.claude).toBeUndefined()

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

  const newer = cliOffer('claude', '2.0.0', '3.0.0')
  async function checkOffer(
    schedule: (steps: {
      finish: () => Promise<void>
      answer: () => Promise<void>
      hold: () => () => void
      reportCurrent: () => void
      failNext: () => void
      holdFailure: () => () => void
    }) => Promise<void>,
    offer = newer
  ) {
    const hostId = 'offer-order'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    try {
      await act(async () => {
        host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
        await checkHostAgentCliUpdates(hostId, host.client)
        const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
        await flushMicrotasks()
        host.setCheckReply({ updates: [offer], current: [] })
        await schedule({
          finish: async () => {
            host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
            await flushMicrotasks()
          },
          answer: async () => {
            host.resolveRun('claude', { ok: true })
            await run
            await flushMicrotasks()
          },
          failNext: () => host.failNextCheck(),
          holdFailure: () => host.holdNextCheck().fail,
          reportCurrent: () => host.setCheckReply({ updates: [], current: ['claude'] }),
          hold: () => host.holdNextCheck().release
        })
        await flushMicrotasks()
      })
      expect(reader.read().done.claude).toBe('2.0.0')
      expect(reader.read().runs.claude).toBeUndefined()
      return reader.read()
    } finally {
      stop()
      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
    }
  }

  it('keeps the newer offer when a finish precedes the answer', async () => {
    const state = await checkOffer(async ({ finish, answer }) => {
      await finish()
      await answer()
    })
    expect(state.updates).toEqual([newer])
    expect(state.updated?.claude).toBeUndefined()
  })

  it('accepts a newer offer from the finish check still in flight at settlement', async () => {
    const state = await checkOffer(async ({ finish, answer, hold }) => {
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
      const release = hold()
      await finish()
      await answer()
      release()
    })
    expect(state.updates).toEqual([newer])
  })

  it('keeps the newer offer when the answer arrives first', async () => {
    const state = await checkOffer(async ({ finish, answer }) => {
      await answer()
      await finish()
    })
    expect(state.updates).toEqual([newer])
  })

  it('keeps a newer offer after a timed-out run answers late', async () => {
    const state = await checkOffer(async ({ finish, answer }) => {
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
      await finish()
      await answer()
    })
    expect(state.updates).toEqual([newer])
  })

  it('clears an old offer read by a delayed same-agent finish', async () => {
    const state = await checkOffer(async ({ finish, answer, reportCurrent }) => {
      await finish()
      reportCurrent()
      await answer()
    })
    expect(state.updates).toEqual([])
    expect(state.updated?.claude).toBe(true)
  })

  it('drops a late run’s in-flight offer that still reports the pre-install version', async () => {
    const state = await checkOffer(
      async ({ finish, answer, hold }) => {
        await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
        const release = hold()
        await finish()
        await answer()
        release()
      },
      cliOffer('claude', '1.0.0', '3.0.0')
    )
    expect(state.updates).toEqual([])
  })
  it('keeps the newer offer recovered by a retry before a late answer', async () => {
    const state = await checkOffer(async ({ finish, answer, failNext }) => {
      await finish()
      failNext()
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
      await answer()
    })
    expect(state.updates).toEqual([newer])
  })

  it('accepts the successful retry still in flight when a late answer lands', async () => {
    const state = await checkOffer(async ({ finish, answer, holdFailure, hold }) => {
      await finish()
      const fail = holdFailure()
      const release = hold()
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
      fail()
      await flushMicrotasks()
      await answer()
      release()
    })
    expect(state.updates).toEqual([newer])
  })

  it('restores the newer offer when a reply-first refresh fails after the finish', async () => {
    const state = await checkOffer(async ({ finish, answer, holdFailure }) => {
      const fail = holdFailure()
      await answer()
      await finish()
      fail()
    })
    expect(state.updates).toEqual([newer])
    expect(state.updated?.claude).toBeUndefined()
  })

  it('keeps the confirmed install when timeout recovery and its retry both fail', async () => {
    const state = await checkOffer(async ({ finish, answer, holdFailure, failNext }) => {
      await finish()
      const fail = holdFailure()
      failNext()
      await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS + 1)
      fail()
      await flushMicrotasks()
      await answer()
    })
    expect(state.updates).toEqual([])
    expect(state.updated?.claude).toBe(true)
  })

  it('applies a distinct same-agent finish after recovering the first offer', async () => {
    const remaining = cliOffer('codex')
    const observer = createFakeAgentCliHost()
    const reader = mountStoreReader('observer')
    const stop = subscribeHostAgentCliUpdateEvents('observer', observer.client)
    try {
      observer.setCheckReply({ updates: [newer], current: [] })
      const state = await checkOffer(async ({ finish, answer, holdFailure, reportCurrent }) => {
        const fail = holdFailure()
        await finish()
        observer.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
        await answer()
        fail()
        await flushMicrotasks()
        reportCurrent()
        observer.setCheckReply({ updates: [remaining], current: ['claude'] })
        await finish()
        observer.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
      })
      expect(state.updates).toEqual([])
      expect(state.updated?.claude).toBeUndefined()
      expect(reader.read().updates).toEqual([remaining])
    } finally {
      stop()
      reader.unmount()
      forgetHostAgentCliUpdates('observer')
    }
  })

  it('clears a lost reply on recovery without claiming a successful install', async () => {
    const hostId = 'lost-after-finish'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(hostId)
    const stop = subscribeHostAgentCliUpdateEvents(hostId, host.client)
    try {
      await act(async () => {
        host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
        await checkHostAgentCliUpdates(hostId, host.client)
        const run = runHostAgentCliUpdate(hostId, host.client, 'claude')
        await flushMicrotasks()
        host.emit({ type: 'agentCliUpdateFinished', agent: 'claude' })
        await flushMicrotasks()
        host.failNextCheck()
        host.setCheckReply({ updates: [], current: ['claude'] })
        host.rejectRun('claude')
        await run
        await flushMicrotasks()
      })
      expect(reader.read().runs.claude).toBeUndefined()
      expect(reader.read().updates).toEqual([])
      expect(reader.read().done.claude).toBeUndefined()
      expect(reader.read().updated?.claude).toBeUndefined()
    } finally {
      stop()
      reader.unmount()
      forgetHostAgentCliUpdates(hostId)
    }
  })

  it('retains an unanswered run across installation changes until its own failure arrives', async () => {
    const id = 'switched-install'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(id)
    try {
      await act(async () => {
        host.setCheckReply({ updates: [cliOffer('codex')], current: [] })
        await checkHostAgentCliUpdates(id, host.client)
        const previous = runHostAgentCliUpdate(id, host.client, 'codex')
        await flushMicrotasks()
        host.setCheckReply({ updates: [cliOffer('codex', '2.0.0', '3.0.0')], current: [] })
        host.resolveRun('codex', { ok: true })
        await previous
        await flushMicrotasks()
        const run = runHostAgentCliUpdate(id, host.client, 'codex')
        await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
        await run
        host.setCheckReply({ updates: [], current: [] })
        host.emit({ type: 'agentCliUpdateFinished', agent: 'codex' })
        await flushMicrotasks()
      })
      const notice = reader.read().unknown.codex
      expect(notice).toBeDefined()
      expect(reader.read().runs.codex).toBeUndefined()
      expect(host.wireSubscriberCount()).toBe(0)
      await act(async () => {
        host.setCheckReply({ updates: [cliOffer('claude')], current: ['codex'] })
        await checkHostAgentCliUpdates(id, host.client, { force: true })
      })
      expect(reader.read().unknown.codex).toBe(notice)
      expect(reader.read().current).toEqual(['codex'])
      await act(async () => {
        host.failNextCheck()
        await checkHostAgentCliUpdates(id, host.client, { force: true })
      })
      expect(reader.read().checkFailed).toBe(true)
      await act(async () => {
        const delayed = host.holdNextCheck()
        const first = checkHostAgentCliUpdates(id, host.client, { force: true })
        host.setCheckReply({ updates: [cliOffer('claude')], current: [] })
        const latest = checkHostAgentCliUpdates(id, host.client, { force: true })
        delayed.release({ updates: [cliOffer('claude')], current: ['codex'] })
        await Promise.all([first, latest])
      })
      expect(reader.read().checkFailed).not.toBe(true)
      expect(reader.read().current).toEqual([])
      expect(reader.read().unknown.codex).toBe(notice)
      expect(reader.read().done.codex).toBeUndefined()
      expect(reader.read().updated?.codex).toBeUndefined()
      await act(async () => {
        const delayed = host.holdNextCheck()
        const check = checkHostAgentCliUpdates(id, host.client, { force: true })
        host.resolveRun('codex', { ok: false, output: 'original installer failed' })
        await flushMicrotasks()
        delayed.release({ updates: [cliOffer('claude')], current: ['codex'] })
        await check
      })
      expect(reader.read().unknown.codex).toBeUndefined()
      expect(reader.read().runs.codex).toMatchObject({
        phase: 'failed',
        output: 'original installer failed'
      })
      expect(reader.read().updates).toEqual([cliOffer('claude')])
    } finally {
      reader.unmount()
      forgetHostAgentCliUpdates(id)
    }
  })

  it('expires without a reconnect and ignores replies after dismissal, retry or host removal', async () => {
    const id = 'expired'
    const host = createFakeAgentCliHost()
    const reader = mountStoreReader(id)
    try {
      await act(async () => {
        const runs = [
          runHostAgentCliUpdate(id, host.client, 'codex'),
          runHostAgentCliUpdate(id, host.client, 'claude')
        ]
        await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
        await Promise.all(runs)
        host.disconnect()
        await vi.advanceTimersByTimeAsync(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
      })
      expect(reader.read().unknown.codex).toBeDefined()
      expect(reader.read().unknown.claude).toBeDefined()
      expect(host.wireSubscriberCount()).toBe(0)
      await act(async () => {
        host.reconnect()
        dismissHostAgentCliOutcome(id, 'codex')
        void runHostAgentCliUpdate(id, host.client, 'claude')
        await flushMicrotasks()
        host.resolveRun('codex', { ok: true })
        host.resolveRun('claude', { ok: false, output: 'superseded' })
        await flushMicrotasks()
      })
      expect(reader.read().unknown).toEqual({})
      expect(reader.read().done).toEqual({})
      expect(reader.read().runs).toEqual({ claude: { phase: 'running' } })
      await act(async () => {
        forgetHostAgentCliUpdates(id)
        host.resolveRun('claude', { ok: true })
        await flushMicrotasks()
      })
      expect(reader.read().done).toEqual({})
    } finally {
      reader.unmount()
      forgetHostAgentCliUpdates(id)
    }
  })
})
