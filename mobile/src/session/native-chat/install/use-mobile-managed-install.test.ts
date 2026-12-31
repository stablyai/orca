import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { RpcClientStreamRegistry } from '../../../transport/rpc/rpc-client-stream-registry'
import { mobileManagedInstallCard } from './mobile-agent-install-card'
import { useMobileManagedInstall, type MobileManagedInstall } from './use-mobile-managed-install'

const IDLE = { available: false, source: null, operation: null }

it.each([10, 100])(
  'tears down when the last viewer leaves over %i visits and fetches fresh state on return',
  async (visits) => {
    let active = 0
    let publish = (_frame: unknown): void => {}
    const subscribe = vi.fn(
      (_method: string, _params: unknown, onData: (frame: unknown) => void) => {
        active += 1
        let open = true
        publish = (frame) => {
          if (open) {
            onData(frame)
          }
        }
        return () => {
          if (!open) {
            return
          }
          open = false
          active -= 1
        }
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only subscribes.
    const client = { subscribe } as unknown as RpcClient
    const latest: { seen: MobileManagedInstall | null } = { seen: null }
    const Chat = (): null => {
      latest.seen = useMobileManagedInstall(client, 'codex', true)
      return null
    }
    const visit = async (): Promise<ReactTestRenderer> => {
      let chat: ReactTestRenderer | undefined
      await act(async () => {
        chat = create(createElement(Chat))
      })
      return chat!
    }

    for (let count = 0; count < visits; count++) {
      const chat = await visit()
      expect(active).toBe(1)
      act(() => chat.unmount())
      expect(active).toBe(0)
    }
    expect(subscribe).toHaveBeenCalledTimes(visits)

    // Two concurrent viewers share one stream; leaving one keeps progress for the survivor.
    const first = await visit()
    const second = await visit()
    expect(active).toBe(1)
    expect(subscribe).toHaveBeenCalledTimes(visits + 1)
    act(() => first.unmount())
    expect(active).toBe(1)
    await act(async () => publish({ ...IDLE, available: true }))
    expect(latest.seen).toMatchObject({ available: true })

    // A host-ended stream releases cleanly, and the next visit opens a fresh subscription.
    await act(async () => publish({ type: 'end' }))
    expect(active).toBe(0)
    act(() => second.unmount())
    const returned = await visit()
    expect(active).toBe(1)
    expect(subscribe).toHaveBeenCalledTimes(visits + 2)
    act(() => returned.unmount())
    expect(active).toBe(0)
  }
)

it('sends request-scoped managedRuntime.unsubscribe on both direct and relayed envelopes', () => {
  const frames: { id: string; method: string; params?: unknown; envelope?: unknown }[] = []
  let seq = 0
  const registry = new RpcClientStreamRegistry({
    nextId: () => `req-${++seq}`,
    getState: () => 'connected',
    sendFrame: (frame) => {
      frames.push(frame)
      return true
    }
  })

  const releaseDirect = registry.subscribe('managedRuntime.subscribe', { agent: 'codex' }, () => {})
  const releaseRelayed = registry.subscribe(
    'managedRuntime.subscribe',
    { agent: 'claude' },
    () => {},
    { envelope: { executionHost: 'server-1' } }
  )

  releaseDirect()
  releaseRelayed()

  expect(frames.slice(2)).toEqual([
    {
      id: 'req-3',
      method: 'managedRuntime.unsubscribe',
      params: { agent: 'codex', subscriptionId: 'req-1' },
      envelope: undefined
    },
    {
      id: 'req-4',
      method: 'managedRuntime.unsubscribe',
      params: { agent: 'claude', subscriptionId: 'req-2' },
      envelope: { executionHost: 'server-1' }
    }
  ])
})

it('invalidates the retained snapshot on last release and requires a fresh frame before offering Cancel', async () => {
  let publish = (_frame: unknown): void => {}
  const subscribe = vi.fn((_method: string, _params: unknown, onData: (frame: unknown) => void) => {
    let open = true
    publish = (frame) => {
      if (open) {
        onData(frame)
      }
    }
    return () => {
      open = false
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only subscribes.
  const client = { subscribe } as unknown as RpcClient
  const latest: { seen: MobileManagedInstall | null } = { seen: null }
  const Chat = ({ shown }: { shown: boolean }): null => {
    latest.seen = useMobileManagedInstall(client, 'codex', shown)
    return null
  }
  const t = (_key: string, fallback: string) => fallback
  let chat: ReactTestRenderer | undefined
  await act(async () => {
    chat = create(createElement(Chat, { shown: true }))
  })
  await act(async () =>
    publish({
      available: true,
      source: null,
      operation: {
        id: 'old-op',
        kind: 'install',
        phase: 'downloading',
        downloadedBytes: 0,
        totalBytes: 10_000
      }
    })
  )
  expect(mobileManagedInstallCard('Codex', latest.seen, t)?.action?.kind).toBe('cancel')

  // Last viewer leaves: snapshot is invalidated so re-entry never exposes stale bytes or Cancel.
  await act(async () => {
    chat!.update(createElement(Chat, { shown: false }))
  })
  expect(latest.seen).toBeNull()

  // Re-entering before the fresh first frame arrives offers no stale Cancel action.
  await act(async () => {
    chat!.update(createElement(Chat, { shown: true }))
  })
  expect(latest.seen).toBeNull()
  expect(mobileManagedInstallCard('Codex', latest.seen, t)).toBeNull()

  // Once the fresh first frame arrives, the current state drives the card.
  await act(async () => publish({ available: true, source: null, operation: null }))
  expect(mobileManagedInstallCard('Codex', latest.seen, t)?.action?.kind).toBe('install')

  // A stream end clears the active state too so a dead stream cannot strand an obsolete action.
  await act(async () => publish({ type: 'error' }))
  expect(latest.seen).toBeNull()

  act(() => chat?.unmount())
})
