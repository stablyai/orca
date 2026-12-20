// The active worktree's session.tabs stream on a relayed WSL host its machine stopped idle was
// retried on backoff, refused each time, logging "subscription failed" every 30 s. It now holds,
// with no call while the host sleeps (E9: nothing here wakes it), and subscribes once listed awake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'

const subscribeRuntimeEnvironment = vi.hoisted(() =>
  vi.fn(async (_request: unknown, _handlers: { onResponse: (response: unknown) => void }) => ({
    unsubscribe: vi.fn()
  }))
)
vi.mock('../../rpc/environment-revisions/runtime-environment-pairing-refresh', () => ({
  subscribeRuntimeEnvironment
}))
vi.mock('../tracking/tracking-decisions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  shouldSyncRuntimeSessionTabs: () => true
}))

import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import { onSessionTabsStreamEnded, onSessionTabsStreamFrame } from './session-tabs-stream-events'
import { installActiveSessionTabsSubscription } from './active-session-subscription'

const RELAYED = 'relayed-wsl:desk-pc:wsl%3AUbuntu'

function view(idle: boolean): RelayedWslHostView {
  return {
    environmentId: RELAYED,
    pairedEnvironmentId: 'desk-pc',
    pairedName: 'Desk PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready',
    ...(idle ? { idle: true as const } : {})
  }
}

function install() {
  const noop = { current: () => {} }
  return installActiveSessionTabsSubscription({
    activeWorktreeId: 'wt-1',
    activeWorktreeRuntimeEnvironmentId: RELAYED,
    activeWorktreeRuntimeConnectionGeneration: 1,
    // Unrevisioned, as getRuntimeEnvironmentRevision reads an environment it never saw.
    activeWorktreeRuntimePairingRevision: undefined,
    workspaceSessionReady: true,
    visibilitySnapshotReceipt: noop,
    visibilitySnapshotApply: { current: () => false },
    visibilitySnapshotAccepted: noop
  })
}

/** Lets the subscribe chain, which starts behind a resolved promise, run. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve))
  await Promise.resolve()
}

beforeEach(() => {
  subscribeRuntimeEnvironment.mockClear()
})
afterEach(() => {
  setRelayedWslHosts([])
  replaceRuntimeEnvironmentRevisions([])
})

describe('active session.tabs stream on a relayed WSL host', () => {
  it('makes no call while its machine has it stopped idle, and subscribes once it is awake', async () => {
    setRelayedWslHosts([view(true)])
    const subscription = install()
    await settle()
    expect(subscribeRuntimeEnvironment).not.toHaveBeenCalled()

    setRelayedWslHosts([view(false)])
    await settle()
    expect(subscribeRuntimeEnvironment).toHaveBeenCalledTimes(1)
    expect(subscribeRuntimeEnvironment.mock.calls[0]?.[0]).toMatchObject({
      selector: RELAYED,
      method: 'session.tabs.subscribe'
    })
    subscription?.()
  })

  it('never subscribes after it is disposed while the host sleeps', async () => {
    setRelayedWslHosts([view(true)])
    const subscription = install()
    await settle()
    subscription?.()

    setRelayedWslHosts([view(false)])
    await settle()
    expect(subscribeRuntimeEnvironment).not.toHaveBeenCalled()
  })

  it('stops retrying once a stream it held ends on a host that went idle, until it wakes', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      setRelayedWslHosts([view(false)])
      const subscription = install()
      await vi.advanceTimersByTimeAsync(0)
      expect(subscribeRuntimeEnvironment).toHaveBeenCalledTimes(1)
      const handlers = subscribeRuntimeEnvironment.mock.calls[0]?.[1]

      // Its machine stops it idle; the open stream is refused and ends.
      setRelayedWslHosts([view(true)])
      handlers?.onResponse({
        id: 'x',
        ok: false,
        error: { code: 'runtime_idle_stopped', message: 'stopped idle' }
      })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(subscribeRuntimeEnvironment).toHaveBeenCalledTimes(1)
      // One line for the stream that ended, none for retries.
      expect(warn).toHaveBeenCalledTimes(1)

      setRelayedWslHosts([view(false)])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(subscribeRuntimeEnvironment).toHaveBeenCalledTimes(2)
      subscription?.()
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })

  it('delivers live workspace frames with only the parent pairing in the catalog', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'desk-pc', createdAt: 1, pairingRevision: 7 }])
    setRelayedWslHosts([view(false)])
    const frames: string[][] = []
    const ends: string[] = []
    const stopFrames = onSessionTabsStreamFrame(({ tabIds }) => frames.push(tabIds))
    const stopEnds = onSessionTabsStreamEnded(({ environmentId }) => ends.push(environmentId))
    const subscription = install()
    try {
      await settle()
      const handlers = subscribeRuntimeEnvironment.mock.calls[0]?.[1]
      const snapshot = { worktree: 'wt-1', publicationEpoch: 'epoch', snapshotVersion: 1, tabs: [] }
      handlers?.onResponse({ ok: true, result: { ...snapshot, type: 'snapshot' } })
      handlers?.onResponse({
        ok: true,
        result: {
          ...snapshot,
          type: 'updated',
          snapshotVersion: 2,
          tabs: [{ id: 'new', type: 'terminal', terminal: 'term-1' }]
        }
      })
      handlers?.onResponse({ ok: true, result: { type: 'end' } })
      expect(frames).toEqual([[], ['new']])
      expect(ends).toEqual([RELAYED])
    } finally {
      subscription?.()
      stopFrames()
      stopEnds()
    }
  })

  it('subscribes at once to an awake host', async () => {
    setRelayedWslHosts([view(false)])
    const subscription = install()
    await settle()
    expect(subscribeRuntimeEnvironment).toHaveBeenCalledTimes(1)
    subscription?.()
  })
})
