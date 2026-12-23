import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useDrawnTabPage, useRelayHandoff, useRememberDrawnTabPage } from './use-drawn-tab-page'
import { useResumedDrawnPage, type BrowserNavigationOutcome } from './use-resumed-drawn-page'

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
  const onResumed = vi.fn()
  function Probe({ hostUrl }: { hostUrl: string }) {
    useResumedDrawnPage({
      client,
      pageId: 'page',
      hostUrl,
      resumeUrl: 'https://drawn.test/',
      onResumed,
      navigateTo
    })
    return null
  }
  let root: ReturnType<typeof create> | undefined
  act(() => void (root = create(createElement(Probe, { hostUrl: 'https://host.test/' }))))
  return {
    navigateTo,
    onResumed,
    // The host's page moves in the same render as the connection returning.
    reconnectAt: (hostUrl: string) =>
      act(() => {
        state = 'connected'
        listeners.forEach((listener) => listener())
        root?.update(createElement(Probe, { hostUrl }))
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
  expect(tab.onResumed).toHaveBeenCalledTimes(1)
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
  expect(tab.onResumed).not.toHaveBeenCalled()
})

it('drops a handoff when the host moved to another page by the time the connection returned', async () => {
  const tab = handoff()
  tab.setState('reconnecting')
  await tab.settle('unsent')
  tab.reconnectAt('https://elsewhere.test/')
  expect(tab.navigateTo).toHaveBeenCalledTimes(1)
  expect(tab.onResumed).toHaveBeenCalled()
})

it('hands the drawn page to the stream on the relay, and takes it back on a direct connection', () => {
  const handedOver: (string | null)[] = []
  const setHandoffUrl = (url: string | null) => void handedOver.push(url)
  function Tab({ localPossible }: { localPossible: boolean }) {
    const args = {
      hostId: 'host',
      worktreeId: 'worktree',
      tabId: 'relayed-tab',
      hostUrl: 'https://a.test/',
      localPossible,
      placesViews: false
    }
    useRelayHandoff(localPossible, args, 'https://b.test/', setHandoffUrl)
    return null
  }
  let root: ReturnType<typeof create> | undefined
  act(() => void (root = create(createElement(Tab, { localPossible: true }))))
  act(() => root?.update(createElement(Tab, { localPossible: false })))
  expect(handedOver.at(-1)).toBe('https://b.test/')
  act(() => root?.update(createElement(Tab, { localPossible: true })))
  expect(handedOver.at(-1)).toBeNull()
})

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
    useRememberDrawnTabPage(true, args, visit ?? page.url)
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
