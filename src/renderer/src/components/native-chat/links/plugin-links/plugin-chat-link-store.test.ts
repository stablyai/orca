// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as LinkStore from './plugin-chat-link-store'

const catalog = vi.hoisted(() => ({ plugins: [{ pluginKey: 'plugin', version: '1.0.0' }] }))
vi.mock('@/store/plugins/catalog/plugin-contribution-catalog', () => ({
  usePluginPanelsStore: (select: (state: typeof catalog) => unknown) => select(catalog),
  ensurePluginPanelsLoaded: vi.fn(),
  isLivePlugin: vi.fn()
}))

type ChatLinkArgs = { pluginKey: string; request: { texts?: string[] } }
const chatLink = vi.fn<(args: ChatLinkArgs) => Promise<unknown>>()
const answerAll = async ({ request }: ChatLinkArgs) => ({ kind: 'resolve', known: request.texts })

async function loadStore(): Promise<typeof LinkStore> {
  vi.resetModules()
  return import('./plugin-chat-link-store')
}

describe('plugin chat link resolve', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    chatLink.mockReset()
    catalog.plugins = [{ pluginKey: 'plugin', version: '1.0.0' }]
    Object.defineProperty(window, 'api', { value: { plugins: { chatLink } }, configurable: true })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('gives every failed batch its own retries', async () => {
    const { usePluginChatLinkKnown } = await loadStore()
    chatLink.mockRejectedValue(new Error('worker starting'))
    const shown = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7']
    const hooks: { result: { current: string } }[] = []
    // Why one at a time: each text flushes as its own batch of the same plugin, link and workspace.
    for (const text of shown) {
      hooks.push(renderHook(() => usePluginChatLinkKnown('plugin', 'question', 'ws', text)))
      await vi.advanceTimersByTimeAsync(30)
    }
    expect(chatLink).toHaveBeenCalledTimes(shown.length)
    chatLink.mockImplementation(answerAll)
    await vi.advanceTimersByTimeAsync(60_000)
    for (const hook of hooks) {
      expect(hook.result.current).toBe('yes')
    }
  })

  it('sends nothing for a link that unmounted before the batch went out', async () => {
    const { usePluginChatLinkKnown } = await loadStore()
    chatLink.mockImplementation(answerAll)
    const closed = renderHook(() => usePluginChatLinkKnown('plugin', 'question', 'ws', 'Q1'))
    closed.unmount()
    await vi.advanceTimersByTimeAsync(30)
    expect(chatLink).not.toHaveBeenCalled()

    const reopened = renderHook(() => usePluginChatLinkKnown('plugin', 'question', 'ws', 'Q1'))
    await vi.advanceTimersByTimeAsync(30)
    expect(chatLink).toHaveBeenCalledTimes(1)
    expect(chatLink.mock.calls[0]?.[0].request.texts).toEqual(['Q1'])
    expect(reopened.result.current).toBe('yes')
  })

  it('keeps a shown link when a later ask says no, which a new link takes', async () => {
    const { usePluginChatLinkKnown } = await loadStore()
    const use = () => usePluginChatLinkKnown('plugin', 'question', 'ws', 'Q1')
    chatLink.mockImplementation(answerAll)
    const shown = renderHook(use)
    await vi.advanceTimersByTimeAsync(30)

    chatLink.mockResolvedValue({ kind: 'resolve', known: [] })
    await vi.advanceTimersByTimeAsync(60_000)
    const later = renderHook(use)
    // Any parent render while the fresh answer is on its way.
    later.rerender()
    await vi.advanceTimersByTimeAsync(30)
    expect(later.result.current).toBe('no')
    expect(shown.result.current).toBe('yes')
  })

  it('takes no answer from before a plugin update, and keeps a drawn link meanwhile', async () => {
    const { usePluginChatLinkKnown } = await loadStore()
    const use = () => usePluginChatLinkKnown('plugin', 'question', 'ws', 'Q1')
    chatLink.mockImplementation(answerAll)
    const shown = renderHook(use)
    await vi.advanceTimersByTimeAsync(30)

    catalog.plugins = [{ pluginKey: 'plugin', version: '2.0.0' }]
    // The new worker is still starting.
    chatLink.mockRejectedValue(new Error('worker starting'))
    shown.rerender()
    expect(shown.result.current).toBe('yes')
    const mounted = renderHook(use)
    expect(mounted.result.current).not.toBe('yes')
    await vi.advanceTimersByTimeAsync(30)
    expect(shown.result.current).toBe('yes')

    chatLink.mockResolvedValue({ kind: 'resolve', known: [] })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(shown.result.current).toBe('no')
  })
})
