import { createElement, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  botItemsPageKey,
  botItemsPageOpenParam,
  createBotItemsPageSlot,
  leaveBotItemsPage,
  useBotItemsPageBack,
  useBotItemsPageHost,
  useBotItemsPageInFront,
  useBotItemsPageOpen,
  usePublishBotItemsPage,
  useShowBotItemsPage,
  type BotItemsPageHost
} from './bot-items-page-host'
import { MobileBotItemsScreen } from './MobileBotItemsScreen'

const replaceMock = vi.fn()
const goBackMock = vi.fn()
let localSearchParams: Record<string, string | string[] | undefined> = {}

vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => (() => void) | void) => {
    useEffect(effect, [effect])
  },
  useLocalSearchParams: () => localSearchParams,
  useNavigation: () => ({ goBack: goBackMock })
}))

vi.mock('../../navigation/route-handoff', () => ({
  useRouteHandoff: () => ({ replace: replaceMock }),
  useBackPastBeneath: () => () => {}
}))

vi.mock('../../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined,
  workspaceRouteHref: (href: string, executionHost?: string) =>
    executionHost ? `${href}${href.includes('?') ? '&' : '?'}executionHost=${executionHost}` : href
}))

const mounted: ReactTestRenderer[] = []

function mount(element: ReturnType<typeof createElement>): ReactTestRenderer {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(element)
  })
  mounted.push(renderer)
  return renderer
}

afterEach(() => {
  while (mounted.length > 0) {
    const renderer = mounted.pop()!
    act(() => renderer.unmount())
  }
  replaceMock.mockReset()
  goBackMock.mockReset()
  localSearchParams = {}
})

describe('MobileBotItemsScreen cold / handed-off route (STA-21488)', () => {
  it('attaches the Items open intent when replacing into the session route', () => {
    localSearchParams = { hostId: 'host-1', worktreeId: 'wt-1' }
    mount(createElement(MobileBotItemsScreen))
    expect(replaceMock).toHaveBeenCalledTimes(1)
    expect(replaceMock).toHaveBeenCalledWith('/h/host-1/session/wt-1?paneKey=bot-items')
  })

  it('omits the Items open intent when already restored so degraded shells cannot loop', () => {
    localSearchParams = { hostId: 'host-1', worktreeId: 'wt-1', restored: '1' }
    mount(createElement(MobileBotItemsScreen))
    expect(replaceMock).toHaveBeenCalledTimes(1)
    expect(replaceMock).toHaveBeenCalledWith('/h/host-1/session/wt-1')
  })
})

describe('bot-items-page-host workspace slot isolation (STA-21489)', () => {
  it('isolates hosts, pushed back handlers, and inFront across per-session slots on the same workspace', () => {
    const slotA = createBotItemsPageSlot()
    const slotB = createBotItemsPageSlot()
    const keyA = botItemsPageKey('host-1', 'wt-1', undefined, slotA)
    const keyB = botItemsPageKey('host-1', 'wt-1', undefined, slotB)
    const hostA: BotItemsPageHost = () => 'page-A'
    const hostB: BotItemsPageHost = () => 'page-B'
    const backA = vi.fn()
    const backB = vi.fn()

    let observedA: BotItemsPageHost | null = null
    let observedB: BotItemsPageHost | null = null
    let inFrontA = false
    let inFrontB = false

    function Session({
      keyId,
      host,
      onRead
    }: {
      keyId: string
      host: BotItemsPageHost | null
      onRead: (h: BotItemsPageHost | null, front: boolean) => void
    }) {
      usePublishBotItemsPage(keyId, host)
      const active = useBotItemsPageHost(keyId)
      const front = useBotItemsPageInFront(keyId)
      useEffect(() => {
        onRead(active, front)
      }, [active, front, onRead])
      return null
    }
    function Pushed({ keyId, back }: { keyId: string; back: () => void }) {
      useBotItemsPageBack(keyId, back)
      useShowBotItemsPage(keyId, true)
      return null
    }

    mount(
      createElement(Session, {
        keyId: keyA,
        host: hostA,
        onRead: (h, f) => {
          observedA = h
          inFrontA = f
        }
      })
    )
    const sessionB = mount(
      createElement(Session, {
        keyId: keyB,
        host: hostB,
        onRead: (h, f) => {
          observedB = h
          inFrontB = f
        }
      })
    )
    mount(createElement(Pushed, { keyId: keyA, back: backA }))
    const pushedB = mount(createElement(Pushed, { keyId: keyB, back: backB }))

    expect(observedA).toBe(hostA)
    expect(observedB).toBe(hostB)
    expect(inFrontA).toBe(true)
    expect(inFrontB).toBe(true)

    // Dismissing session B's Items page must not dismiss session A's or affect session A's host/inFront.
    leaveBotItemsPage(keyB)
    expect(backB).toHaveBeenCalledTimes(1)
    expect(backA).not.toHaveBeenCalled()

    act(() => {
      pushedB.unmount()
      sessionB.unmount()
    })
    expect(observedA).toBe(hostA)
    expect(inFrontA).toBe(true)
  })
})

describe('bot-items-page-host pending opens bound (STA-21491)', () => {
  it('evicts oldest unconsumed open params so refused pushes cannot grow opens unbounded', () => {
    const ids: string[] = []
    for (let i = 0; i < 64; i += 1) {
      ids.push(botItemsPageOpenParam({ item: `item-${i}` }))
    }
    let oldestOpen: unknown = null
    let newestOpen: unknown = null
    function Probe({ id, onRead }: { id: string; onRead: (v: unknown) => void }) {
      const open = useBotItemsPageOpen(id)
      useEffect(() => {
        onRead(open)
      }, [open, onRead])
      return null
    }
    mount(
      createElement(Probe, {
        id: ids[0],
        onRead: (v) => {
          oldestOpen = v
        }
      })
    )
    mount(
      createElement(Probe, {
        id: ids.at(-1)!,
        onRead: (v) => {
          newestOpen = v
        }
      })
    )
    // Oldest refused push should have been evicted (falling back to items list), newest still intact.
    expect(oldestOpen).toEqual({ tab: 'items' })
    expect(newestOpen).toEqual({ item: 'item-63' })
  })
})
