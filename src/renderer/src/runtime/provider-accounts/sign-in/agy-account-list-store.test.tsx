// @vitest-environment happy-dom

import { useOnLaterChange } from '@/components/settings/accounts/providers/use-on-later-change'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcSubscriptionHandlers } from '../../rpc/subscriptions/runtime-rpc-subscribe'

import type * as AntigravityAccountsClient from './runtime-antigravity-accounts-client'

const rpcMock = vi.hoisted(() => {
  const handlers: RuntimeRpcSubscriptionHandlers[] = []
  return {
    call: vi.fn(),
    subscribe: vi.fn(),
    handlers
  }
})

vi.mock('./runtime-antigravity-accounts-client', async (original) => {
  const actual = await original<typeof AntigravityAccountsClient>()
  return {
    ...actual,
    callAntigravityAccounts: (...args: unknown[]) => rpcMock.call(...args),
    subscribeAntigravityLoginChanges: async (
      owner: RuntimeClientTarget,
      handlers: RuntimeRpcSubscriptionHandlers
    ) => {
      rpcMock.subscribe(owner)
      rpcMock.handlers.push(handlers)
      return {
        unsubscribe: () => {
          const idx = rpcMock.handlers.indexOf(handlers)
          if (idx !== -1) {
            rpcMock.handlers.splice(idx, 1)
          }
        }
      }
    }
  }
})

import { applyAgyAccountList, applyAgyAccountRename } from './agy-account-list-store'
import { useAgyAccountList } from './use-agy-account-list'

const LOCAL: RuntimeClientTarget = { kind: 'local' }
const HOST: AntigravityAccountTarget = { runtime: 'host' }

const makeState = (
  activeId: string,
  extra: Partial<AntigravityAccountState> = {}
): AntigravityAccountState => ({
  accounts: [
    {
      id: 'a1',
      email: 'a@example.com',
      subject: 'sub-a',
      authMethod: 'oauth-personal',
      createdAt: 1,
      updatedAt: 1
    },
    {
      id: 'a2',
      email: 'b@example.com',
      subject: 'sub-b',
      authMethod: 'oauth-personal',
      createdAt: 2,
      updatedAt: 2
    }
  ],
  activeAccountId: activeId,
  selectedAccountId: activeId,
  currentAccount: {
    email: activeId === 'a1' ? 'a@example.com' : 'b@example.com',
    subject: activeId === 'a1' ? 'sub-a' : 'sub-b',
    authMethod: 'oauth-personal',
    identityKnown: true
  },
  ...extra
})

beforeEach(() => {
  vi.useFakeTimers()
  rpcMock.call.mockReset()
  rpcMock.subscribe.mockReset()
  rpcMock.handlers.length = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useAgyAccountList usageMenu reduced mode', () => {
  it('skips eager List, keeps reduced results local to the menu, reattaches to observed streams, and rejects stale reads after a newer mutation', async () => {
    // Settings holds a full list with chat fields and observes the shared login stream.
    rpcMock.call.mockResolvedValueOnce(makeState('a1', { chatUsesAgy: true, agyInstalled: true }))
    const settings = renderHook(() => useAgyAccountList(LOCAL, HOST, { follow: true }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(settings.result.current.state?.chatUsesAgy).toBe(true)
    expect(rpcMock.handlers).toHaveLength(1)
    // Emit initial stream frame for Settings; let Settings' ready-frame List resolve.
    rpcMock.call.mockResolvedValueOnce(makeState('a1', { chatUsesAgy: true, agyInstalled: true }))
    act(() => {
      rpcMock.handlers[0]?.onEvent({ loginRevision: 0, followId: 'f1' })
    })
    await act(async () => {
      await Promise.resolve()
    })
    rpcMock.call.mockClear()

    // Opening the Darwin usage menu while Settings already observes the stream triggers one reduced read without overwriting Settings' chat fields.
    const reducedPending = Promise.withResolvers<AntigravityAccountState>()
    rpcMock.call.mockImplementationOnce(() => reducedPending.promise)
    const menu = renderHook(
      ({ follow }) => useAgyAccountList(LOCAL, HOST, { follow, usageMenu: true }),
      { initialProps: { follow: false } }
    )
    expect(rpcMock.call).not.toHaveBeenCalled()
    expect(menu.result.current.state?.activeAccountId).toBe('a1')

    await act(async () => {
      menu.rerender({ follow: true })
    })
    expect(rpcMock.call).toHaveBeenCalledTimes(1)
    expect(rpcMock.call).toHaveBeenLastCalledWith(LOCAL, HOST, 'List', undefined, {
      usageMenu: true,
      timeoutMs: undefined
    })
    await act(async () => {
      reducedPending.resolve(makeState('a2'))
      await Promise.resolve()
    })
    expect(menu.result.current.state?.activeAccountId).toBe('a2')
    expect(settings.result.current.state?.chatUsesAgy).toBe(true)
    expect(settings.result.current.state?.activeAccountId).toBe('a1')

    // Rename propagates to the local reduced view immediately.
    act(() => {
      applyAgyAccountRename(LOCAL, HOST, 'a2', 'Work')
    })
    expect(menu.result.current.state?.accounts.find((a) => a.id === 'a2')?.displayName).toBe('Work')

    // Closing and reopening against the same observed stream delivers a fresh reduced read; a newer mutation during that read wins.
    menu.rerender({ follow: false })
    const raced = Promise.withResolvers<AntigravityAccountState>()
    rpcMock.call.mockImplementationOnce(() => raced.promise)
    await act(async () => {
      menu.rerender({ follow: true })
    })
    expect(rpcMock.call).toHaveBeenCalledTimes(2)

    act(() => {
      applyAgyAccountList(LOCAL, HOST, makeState('a1', { chatUsesAgy: true }))
    })
    await act(async () => {
      raced.resolve(makeState('a2'))
      await Promise.resolve()
    })
    expect(menu.result.current.state?.activeAccountId).toBe('a1')

    menu.unmount()
    settings.unmount()
  })

  it.each(['full', 'menu'])(
    'keeps the newer menu login when the %s reply arrives first',
    async (first) => {
      const full = Promise.withResolvers<AntigravityAccountState>()
      const reduced = Promise.withResolvers<AntigravityAccountState>()
      rpcMock.call.mockReturnValueOnce(full.promise).mockReturnValueOnce(reduced.promise)
      const settings = renderHook(() => useAgyAccountList(LOCAL, HOST, { follow: true }))
      settings.unmount()
      const menu = renderHook(() =>
        useAgyAccountList(LOCAL, HOST, { follow: true, usageMenu: true })
      )
      await act(async () => {
        rpcMock.handlers.at(-1)?.onEvent({ loginRevision: 1, followId: 'menu' })
      })
      const resolveFull = () => full.resolve(makeState('a1', { chatUsesAgy: true }))
      const resolveMenu = () => reduced.resolve(makeState('a2'))
      await act(async () => (first === 'full' ? resolveFull() : resolveMenu()))
      await act(async () => (first === 'full' ? resolveMenu() : resolveFull()))
      expect(menu.result.current.activeAccountId).toBe('a2')
      menu.unmount()
    }
  )

  it('drops a stale revision and follows the latest login after overlapping updates', async () => {
    const old = Promise.withResolvers<AntigravityAccountState>()
    const latest = Promise.withResolvers<AntigravityAccountState>()
    rpcMock.call.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise)
    const menu = renderHook(() => useAgyAccountList(LOCAL, HOST, { follow: true, usageMenu: true }))
    const frame = (loginRevision: number) =>
      rpcMock.handlers[0]?.onEvent({ loginRevision, followId: 'new' })
    await act(async () => {
      frame(1)
    })
    await act(async () => {
      frame(2)
      frame(3)
    })
    await act(async () => {
      old.resolve(makeState('a1'))
    })
    expect(menu.result.current.state).toBeNull()
    await act(async () => {
      latest.resolve(makeState('a2'))
    })
    expect(menu.result.current.activeAccountId).toBe('a2')
    menu.unmount()
  })

  it('starts a new active-account baseline on reopen before the watcher answers', async () => {
    rpcMock.call.mockResolvedValue(makeState('a2'))
    const menu = renderHook(
      ({ open, id }) => {
        const list = useAgyAccountList(LOCAL, HOST, { follow: open, usageMenu: true })
        useOnLaterChange(open ? id : null, () => void list.refresh({ fresh: true }), !open)
        return list.state
      },
      { initialProps: { open: true, id: 'a1' } }
    )
    menu.rerender({ open: false, id: 'a1' })
    await act(async () => {
      menu.rerender({ open: true, id: 'a2' })
    })
    expect(menu.result.current).toBeNull()
    await act(async () => {
      rpcMock.handlers.at(-1)?.onEvent({ loginRevision: 1, followId: 'reopened' })
    })
    expect(menu.result.current?.activeAccountId).toBe('a2')
    rpcMock.call.mockResolvedValue(makeState('a1'))
    await act(async () => {
      menu.rerender({ open: true, id: 'a1' })
    })
    expect(menu.result.current?.activeAccountId).toBe('a1')
    menu.unmount()
  })

  it('bounds a missing first frame to one reduced reread and cancels it on close', async () => {
    rpcMock.call.mockResolvedValue(makeState('a1'))
    const menu = renderHook(
      ({ follow }) => useAgyAccountList(LOCAL, HOST, { follow, usageMenu: true }),
      { initialProps: { follow: true } }
    )
    // Closing before the fallback fires cancels it with zero List calls.
    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    menu.rerender({ follow: false })
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(rpcMock.call).not.toHaveBeenCalled()

    // Reopening with no first frame fires one bounded reduced reread within the 20 s List budget.
    await act(async () => {
      menu.rerender({ follow: true })
    })
    await act(async () => {
      vi.advanceTimersByTime(4000)
      await Promise.resolve()
    })
    expect(rpcMock.call).toHaveBeenCalledTimes(1)
    expect(rpcMock.call.mock.calls[0]?.[4]).toMatchObject({ usageMenu: true })
    expect(rpcMock.call.mock.calls[0]?.[4]?.timeoutMs).toBeLessThanOrEqual(20_000)
    menu.unmount()
  })
  it('releases a lost queued fallback at the original deadline and ignores its late reply', async () => {
    const first = Promise.withResolvers<AntigravityAccountState>()
    const lost = Promise.withResolvers<AntigravityAccountState>()
    rpcMock.call
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(lost.promise)
      .mockResolvedValue(makeState('a2'))
    const menu = renderHook(() => useAgyAccountList(LOCAL, HOST, { follow: true, usageMenu: true }))
    try {
      await act(async () => {
        void menu.result.current.refresh({ fresh: true })
      })
      await act(async () => {
        vi.advanceTimersByTime(5000)
        first.resolve(makeState('a1'))
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000)
      })
      await act(async () => {
        rpcMock.handlers.at(-1)?.onEvent({ loginRevision: 1, followId: 'after-timeout' })
      })
      expect(menu.result.current.activeAccountId).toBe('a2')
      await act(async () => lost.resolve(makeState('a1')))
      expect(menu.result.current.activeAccountId).toBe('a2')
    } finally {
      menu.unmount()
    }
  })

  it.each([
    [19900, 'a2'],
    [19999, 'a2'],
    [20000, 'a1'],
    [20100, 'a1']
  ] as const)(
    'only lets an unexpired fallback supersede a reply at %i ms',
    async (at, expected) => {
      const first = Promise.withResolvers<AntigravityAccountState>()
      rpcMock.call.mockReturnValueOnce(first.promise).mockResolvedValue(makeState('a2'))
      const menu = renderHook(() =>
        useAgyAccountList(LOCAL, HOST, { follow: true, usageMenu: true })
      )
      try {
        await act(async () => {
          vi.advanceTimersByTime(2000)
          void menu.result.current.refresh({ fresh: true })
        })
        await act(async () => {
          vi.advanceTimersByTime(at - 2000)
          if (at === 19999) {
            // Cross the deadline between reply evaluation and the queued read.
            vi.spyOn(performance, 'now')
              .mockReturnValueOnce(at)
              .mockReturnValue(at + 2)
          }
          first.resolve(makeState('a1'))
        })
        expect(menu.result.current.activeAccountId).toBe(expected)
      } finally {
        vi.restoreAllMocks()
        menu.unmount()
      }
    }
  )
})
