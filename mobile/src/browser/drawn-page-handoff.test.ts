import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  forgetDrawnBrowserUrl,
  rememberDrawnBrowserUrl,
  rememberedDrawnBrowserPage
} from './drawn-browser-url-memory'
import { useDrawnTabPage, useRelayHandoff, useRememberDrawnTabPage } from './use-drawn-tab-page'
import {
  useDrawnPageHandoff,
  useResumedDrawnPage,
  type BrowserNavigationOutcome
} from './use-resumed-drawn-page'

function handoff() {
  let state = 'connected'
  const listeners = new Set<() => void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the connection state.
  const client = {
    getState: () => state,
    onStateChange: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  } as unknown as RpcClient
  const settle: ((outcome: BrowserNavigationOutcome) => void)[] = []
  const navigateTo = vi.fn(
    (_url: string) => new Promise<BrowserNavigationOutcome>((resolve) => settle.push(resolve))
  )
  const onEnded = vi.fn()
  let surface: ReturnType<typeof useDrawnPageHandoff> | undefined
  function Pane({ hostUrl }: { hostUrl: string }) {
    useResumedDrawnPage({
      client,
      pageId: 'page',
      hostUrl,
      handoff: surface?.handoff ?? null,
      onResumed: surface?.endHandoff,
      navigateTo
    })
    return null
  }
  // A null pane is the tab drawn on the phone; another key is the pane remounting, as full screen does.
  function Surface({ hostUrl, pane }: { hostUrl: string; pane: string | null }) {
    surface = useDrawnPageHandoff(onEnded)
    return pane === null ? null : createElement(Pane, { key: pane, hostUrl })
  }
  const show = (pane: string | null, hostUrl = 'https://host.test/') =>
    createElement(Surface, { hostUrl, pane })
  let root: ReturnType<typeof create> | undefined
  act(() => void (root = create(show('inline'))))
  act(() => surface?.handOver('https://drawn.test/'))
  return {
    navigateTo,
    onEnded,
    pending: () => surface?.handoff?.url ?? null,
    showPane: (pane: string | null) => act(() => root?.update(show(pane))),
    handOver: (url: string | null) => act(() => surface?.handOver(url)),
    // The host's page moves in the same render as the connection returning.
    reconnectAt: (hostUrl: string) =>
      act(() => {
        state = 'connected'
        listeners.forEach((listener) => listener())
        root?.update(show('inline', hostUrl))
      }),
    setState: (next: string) =>
      act(() => {
        state = next
        listeners.forEach((listener) => listener())
      }),
    settle: (outcome: BrowserNavigationOutcome) =>
      act(async () => {
        settle.shift()?.(outcome)
      })
  }
}

it('never resends a handoff the host may have received before the connection dropped', async () => {
  const tab = handoff()
  tab.setState('reconnecting')
  tab.setState('connected')
  await tab.settle('answered')
  expect(tab.navigateTo).toHaveBeenCalledTimes(1)
  expect(tab.pending()).toBeNull()
})

it('sends a handoff that never left the phone again, once per connection', async () => {
  const tab = handoff()
  await tab.settle('unsent')
  expect(tab.navigateTo).toHaveBeenCalledTimes(1)
  tab.setState('reconnecting')
  tab.setState('connected')
  expect(tab.navigateTo).toHaveBeenCalledTimes(2)
  tab.setState('reconnecting')
  tab.setState('connected')
  await tab.settle('unsent')
  expect(tab.navigateTo).toHaveBeenCalledTimes(3)
  expect(tab.pending()).toBe('https://drawn.test/')
})

it('drops a handoff when the host moved to another page by the time the connection returned', async () => {
  const tab = handoff()
  tab.setState('reconnecting')
  await tab.settle('unsent')
  tab.reconnectAt('https://elsewhere.test/')
  expect(tab.navigateTo).toHaveBeenCalledTimes(1)
  expect(tab.pending()).toBeNull()
})

it('waits for a handoff that is still out when full screen remounts the pane', async () => {
  const tab = handoff()
  tab.showPane('full screen')
  expect(tab.navigateTo).toHaveBeenCalledTimes(1)
  await tab.settle('unsent')
  expect(tab.navigateTo).toHaveBeenCalledTimes(2)
  await tab.settle('answered')
  expect(tab.navigateTo).toHaveBeenCalledTimes(2)
  expect(tab.pending()).toBeNull()
})

it('keeps a newer handoff when an older one is answered after its pane is gone', async () => {
  const tab = handoff()
  tab.showPane(null)
  tab.handOver(null)
  tab.handOver('https://newer.test/')
  await tab.settle('answered')
  expect(tab.pending()).toBe('https://newer.test/')
  // The drawn page is remembered until this runs.
  expect(tab.onEnded).not.toHaveBeenCalled()
  tab.showPane('streamed again')
  expect(tab.navigateTo).toHaveBeenLastCalledWith('https://newer.test/')
})

it.each([
  { drawnOn: 'host', relayedAt: 'https://a.test/', handedOver: 'https://b.test/' },
  // The host's page moved as the connection did, so it is the newer one.
  { drawnOn: 'host', relayedAt: 'https://c.test/', handedOver: null },
  // A page on the phone's own network is not the host's to open.
  { drawnOn: 'phone', relayedAt: 'https://a.test/', handedOver: null }
] as const)(
  'on the relay, a tab drawn on the $drawnOn network with the host at $relayedAt hands over $handedOver',
  (row) => {
    const calls: (string | null)[] = []
    const handOver = (url: string | null) => void calls.push(url)
    function Tab({ localPossible, hostUrl }: { localPossible: boolean; hostUrl: string }) {
      const args = {
        hostId: 'host',
        worktreeId: 'worktree',
        tabId: 'relayed-tab',
        hostUrl,
        localPossible,
        placesViews: false
      }
      useRelayHandoff(localPossible ? row.drawnOn : null, args, 'https://b.test/', handOver)
      return null
    }
    const direct = { localPossible: true, hostUrl: 'https://a.test/' }
    let root: ReturnType<typeof create> | undefined
    act(() => void (root = create(createElement(Tab, direct))))
    act(() => root?.update(createElement(Tab, { localPossible: false, hostUrl: row.relayedAt })))
    expect(calls.at(-1)).toBe(row.handedOver)
    act(() => root?.update(createElement(Tab, direct)))
    expect(calls.at(-1)).toBeNull()
  }
)

it('reopens a drawn tab on its page until the host moves the tab, even while it is drawn', () => {
  let opened = ''
  function Tab({ hostUrl, visit }: { hostUrl: string; visit?: string }) {
    const args = {
      hostId: 'host',
      worktreeId: 'worktree',
      tabId: 'tab',
      hostUrl,
      localPossible: true,
      placesViews: false
    }
    const { page } = useDrawnTabPage(args)
    opened = page.url
    useRememberDrawnTabPage('host', args, visit ?? page.url)
    return null
  }
  const mount = (hostUrl: string) => {
    let root: ReturnType<typeof create> | undefined
    act(() => void (root = create(createElement(Tab, { hostUrl }))))
    return {
      render: (props: { hostUrl: string; visit?: string }) =>
        act(() => root?.update(createElement(Tab, props))),
      unmount: () => act(() => root?.unmount())
    }
  }

  const first = mount('https://a.test/')
  first.render({ hostUrl: 'https://a.test/', visit: 'https://x.test/' })
  first.unmount()
  const second = mount('https://a.test/')
  expect(opened).toBe('https://x.test/')

  second.render({ hostUrl: 'https://b.test/' })
  second.unmount()
  mount('https://b.test/')
  expect(opened).toBe('https://b.test/')
})

it("drops the phone network with the page when the host's page replaces it on the relay", () => {
  const seen: { url: string; network: string | null }[] = []
  rememberDrawnBrowserUrl('host', 'worktree', 'kept', {
    url: 'https://home.test/',
    hostUrl: 'https://a.test/',
    network: 'phone'
  })
  function Tab({ hostUrl, localPossible }: { hostUrl: string; localPossible: boolean }) {
    const { page } = useDrawnTabPage({
      hostId: 'host',
      worktreeId: 'worktree',
      tabId: 'kept',
      hostUrl,
      localPossible,
      placesViews: false
    })
    seen.push({ url: page.url, network: page.network })
    return null
  }
  let root: ReturnType<typeof create> | undefined
  const show = (hostUrl: string, localPossible: boolean) =>
    act(() => {
      const tab = createElement(Tab, { hostUrl, localPossible })
      if (root) {
        root.update(tab)
      } else {
        root = create(tab)
      }
    })
  show('https://a.test/', true)
  show('https://a.test/', false)
  expect(seen.at(-1)).toEqual({ url: 'https://home.test/', network: 'phone' })
  show('https://internal.test/', false)
  show('https://internal.test/', true)
  expect(seen.at(-1)).toEqual({ url: 'https://internal.test/', network: null })
})

it('forgets a handed-over page only while the tab still remembers that one', () => {
  const remember = (url: string) =>
    rememberDrawnBrowserUrl('host', 'worktree', 'late', {
      url,
      hostUrl: 'https://a.test/',
      network: 'host'
    })
  const remembered = () =>
    rememberedDrawnBrowserPage('host', 'worktree', 'late', 'https://a.test/')?.url
  remember('https://newer.test/')
  forgetDrawnBrowserUrl('host', 'worktree', 'late', 'https://older.test/')
  expect(remembered()).toBe('https://newer.test/')
  forgetDrawnBrowserUrl('host', 'worktree', 'late', 'https://newer.test/')
  expect(remembered()).toBeUndefined()
})
