// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginFrameEntry } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { type PluginFrameEntryState, usePluginFrameEntry } from './use-plugin-frame-entry'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function Harness(props: {
  pluginKey: string
  contributionId: string
  onState: (state: PluginFrameEntryState) => void
}): React.JSX.Element {
  const { entry } = usePluginFrameEntry('panel', props.pluginKey, props.contributionId)
  props.onState(entry)
  return <div data-status={entry.status} />
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('usePluginFrameEntry read serialization', () => {
  it('serializes same-binding reads across unmount/remount so a failing read cannot revoke the next session', async () => {
    const activeTokens = new Map<string, string>()
    let nextTokenNumber = 0
    const firstRead = createDeferred<void>()
    const secondRead = createDeferred<void>()
    const startedReads: number[] = []

    const readPanelEntry = vi.fn(
      async ({
        pluginKey,
        panelId
      }: {
        pluginKey: string
        panelId: string
      }): Promise<PluginFrameEntry | null> => {
        const callIndex = startedReads.length + 1
        startedReads.push(callIndex)
        const bindingKey = `${pluginKey}\0${panelId}`
        // Mirrors PluginPanelSessions.issue(): concurrent opens for the same binding reuse one token.
        let token = activeTokens.get(bindingKey)
        if (!token) {
          nextTokenNumber += 1
          token = `session-${nextTokenNumber}`
          activeTokens.set(bindingKey, token)
        }

        if (callIndex === 1) {
          await firstRead.promise
          // Mirrors plugin-frame-entry-ipc.ts revoking the issued token when guest prep returns null.
          if (activeTokens.get(bindingKey) === token) {
            activeTokens.delete(bindingKey)
          }
          return null
        }

        await secondRead.promise
        return {
          html: '<p>ready</p>',
          sessionToken: token
        }
      }
    )

    vi.stubGlobal('api', { plugins: { readPanelEntry } })

    let slotAState: PluginFrameEntryState = { status: 'loading' }
    let slotBState: PluginFrameEntryState = { status: 'loading' }

    const slotA = render(
      <Harness
        pluginKey="samples.moved"
        contributionId="panel"
        onState={(state) => {
          slotAState = state
        }}
      />
    )
    expect(startedReads).toEqual([1])

    slotA.unmount()
    const slotB = render(
      <Harness
        pluginKey="samples.moved"
        contributionId="panel"
        onState={(state) => {
          slotBState = state
        }}
      />
    )
    await flushMicrotasks()

    expect(startedReads).toEqual([1])

    firstRead.resolve()
    await flushMicrotasks()
    expect(startedReads).toEqual([1, 2])

    secondRead.resolve()
    await flushMicrotasks()

    expect(slotAState.status).toBe('loading')
    expect(slotBState).toEqual({
      status: 'ready',
      html: '<p>ready</p>',
      sessionToken: 'session-2',
      revision: 1
    })
    expect(activeTokens.get('samples.moved\0panel')).toBe('session-2')
    slotB.unmount()
  })

  it('skips cancelled queued reads and recovers after a rejected read', async () => {
    const firstRead = createDeferred<PluginFrameEntry | null>()
    const nextRead = createDeferred<PluginFrameEntry | null>()
    let calls = 0

    const readPanelEntry = vi.fn(() => {
      calls += 1
      return calls === 1 ? firstRead.promise : nextRead.promise
    })
    vi.stubGlobal('api', { plugins: { readPanelEntry } })

    let latestState: PluginFrameEntryState = { status: 'loading' }

    const first = render(
      <Harness pluginKey="samples.burst" contributionId="panel" onState={() => {}} />
    )
    first.unmount()

    const cancelledWaiter = render(
      <Harness pluginKey="samples.burst" contributionId="panel" onState={() => {}} />
    )
    cancelledWaiter.unmount()

    const finalMount = render(
      <Harness
        pluginKey="samples.burst"
        contributionId="panel"
        onState={(state) => {
          latestState = state
        }}
      />
    )
    await flushMicrotasks()
    expect(calls).toBe(1)

    firstRead.reject(new Error('ipc failed'))
    await flushMicrotasks()
    expect(calls).toBe(2)

    nextRead.resolve({ html: '<p>recovered</p>', sessionToken: 'session-recovered' })
    await flushMicrotasks()

    expect(latestState).toEqual({
      status: 'ready',
      html: '<p>recovered</p>',
      sessionToken: 'session-recovered',
      revision: 1
    })
    finalMount.unmount()
  })

  it('keeps reads for different panel bindings concurrent', async () => {
    const slowRead = createDeferred<PluginFrameEntry | null>()
    const fastRead = createDeferred<PluginFrameEntry | null>()

    const readPanelEntry = vi.fn(({ pluginKey }: { pluginKey: string }) =>
      pluginKey === 'samples.slow' ? slowRead.promise : fastRead.promise
    )
    vi.stubGlobal('api', { plugins: { readPanelEntry } })

    let slowState: PluginFrameEntryState = { status: 'loading' }
    let fastState: PluginFrameEntryState = { status: 'loading' }

    render(
      <>
        <Harness
          pluginKey="samples.slow"
          contributionId="panel"
          onState={(state) => {
            slowState = state
          }}
        />
        <Harness
          pluginKey="samples.fast"
          contributionId="panel"
          onState={(state) => {
            fastState = state
          }}
        />
      </>
    )

    fastRead.resolve({ html: '<p>fast</p>', sessionToken: 'session-fast' })
    await flushMicrotasks()

    expect(slowState.status).toBe('loading')
    expect(fastState).toEqual({
      status: 'ready',
      html: '<p>fast</p>',
      sessionToken: 'session-fast',
      revision: 1
    })

    slowRead.resolve({ html: '<p>slow</p>', sessionToken: 'session-slow' })
    await flushMicrotasks()

    expect(slowState).toEqual({
      status: 'ready',
      html: '<p>slow</p>',
      sessionToken: 'session-slow',
      revision: 1
    })
  })
})
