// @vitest-environment happy-dom
import type React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PANEL_WATCHDOG_PONG_TIMEOUT_MS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS } from './plugin-panel-retention'
import { PANEL_HIDDEN_WATCHDOG_TIMING } from './health/plugin-panel-watchdog'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { acquireWebviewsDragPassthrough } from '../../browser-pane/host-guest/drag/webview-drag-passthrough'
import { RetainedPluginPanels } from './RetainedPluginPanels'

const KEPT = 'plugin:samples.kept/panel'
const KEPT_TOO = 'plugin:samples.also/panel'
const PLAIN = 'plugin:samples.plain/panel'

function plugin(name: string, retainWhenHidden: boolean): PluginHostListEntry {
  const pluginKey = `samples.${name}`
  return {
    pluginKey,
    consentFingerprint: 'test',
    name,
    version: '1.0.0',
    publisher: 'samples',
    status: 'idle',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [
      {
        id: 'panel',
        title: name,
        tabKey: `plugin:${pluginKey}/panel`,
        ...(retainWhenHidden ? { retainWhenHidden: true as const } : {})
      }
    ],
    commands: [],
    hasWorker: false,
    restarts: 0
  }
}

let readPanelEntry: ReturnType<typeof vi.fn>
let notePanelEvicted: ReturnType<typeof vi.fn>
let entryFails: Set<string>
/** Bumped to give every panel new HTML, as a plugin update would. */
let entryVersion: number
let changeListeners: Set<() => void>

beforeAll(async () => {
  // happy-dom's `<webview>` has no IPC; a no-op send makes it a guest element to the host.
  Object.defineProperty(HTMLElement.prototype, 'send', { value: () => {}, configurable: true })
  // Load the lazy panel module once, so each test's settle only waits on React, not the import.
  await import('./PluginPanel')
}, 60_000)

afterAll(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'send')
})

beforeEach(() => {
  entryFails = new Set()
  entryVersion = 1
  changeListeners = new Set()
  readPanelEntry = vi.fn(async ({ pluginKey }: { pluginKey: string }) =>
    entryFails.has(pluginKey)
      ? null
      : {
          html: `<p>panel ${entryVersion}</p>`,
          sessionToken: `session:${pluginKey}`,
          guest: { partition: `persist:plugin-${pluginKey}`, url: `orca-plugin://${pluginKey}/` }
        }
  )
  const plugins = [plugin('kept', true), plugin('also', true), plugin('plain', false)]
  notePanelEvicted = vi.fn()
  vi.stubGlobal('api', {
    plugins: {
      readPanelEntry,
      notePanelEvicted,
      list: async () => plugins,
      onChanged: (listener: () => void) => {
        changeListeners.add(listener)
        return () => changeListeners.delete(listener)
      }
    }
  })
  usePluginPanelsStore.getState().setPlugins(plugins)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Lets the lazy panel module and the entry read settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function mount(
  shown: string | null,
  now?: () => number
): {
  container: HTMLElement
  show: (tabKey: string | null) => Promise<void>
  /** Shows a tab without waiting on timers, for tests that fake them. */
  showNow: (tabKey: string | null) => void
} {
  const tree = (tabKey: string | null): React.JSX.Element => (
    <div>
      <RetainedPluginPanels shownTabKey={tabKey} now={now} />
    </div>
  )
  const view = render(tree(shown))
  return {
    container: view.container,
    show: async (tabKey) => {
      view.rerender(tree(tabKey))
      await settle()
    },
    showNow: (tabKey) => act(() => view.rerender(tree(tabKey)))
  }
}

const webviewOf = (container: HTMLElement, tabKey: string): Element | null =>
  container.querySelector(
    `webview[src="orca-plugin://${tabKey.slice('plugin:'.length, -'/panel'.length)}/"]`
  )

function frameOf(container: HTMLElement, tabKey: string): HTMLElement {
  const frame = webviewOf(container, tabKey)
  if (!(frame instanceof HTMLElement)) {
    throw new Error(`no frame for ${tabKey}`)
  }
  return frame
}

const evictionOf = (name: string, reason: string) => ({
  pluginKey: `samples.${name}`,
  panelId: 'panel',
  reason
})

/** The slot wrapping a panel's frame. */
const slotOf = (container: HTMLElement, tabKey: string): HTMLElement | null =>
  webviewOf(container, tabKey)?.parentElement ?? null

describe('RetainedPluginPanels', () => {
  it('renders nothing while no plugin panel is shown or kept', () => {
    const { container } = mount(null)
    expect(container.firstElementChild?.childElementCount).toBe(0)
  })

  it('keeps an opted-in panel frame across a tab switch and a sidebar close', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    const frame = webviewOf(container, KEPT)
    expect(frame).not.toBeNull()

    await show(PLAIN)
    await show(null)
    await show(KEPT)

    expect(webviewOf(container, KEPT)).toBe(frame)
    expect(readPanelEntry).toHaveBeenCalledTimes(2)
  })

  it('gives a panel that did not opt in a new frame each time it is shown', async () => {
    const { container, show } = mount(PLAIN)
    await settle()
    const frame = webviewOf(container, PLAIN)
    expect(frame).not.toBeNull()

    await show(null)
    expect(webviewOf(container, PLAIN)).toBeNull()
    await show(PLAIN)

    expect(webviewOf(container, PLAIN)).not.toBeNull()
    expect(webviewOf(container, PLAIN)).not.toBe(frame)
  })

  it('hides a kept panel in place: inert, aria-hidden, display none, not a capture surface', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    const slot = slotOf(container, KEPT)
    expect(slot?.getAttribute('data-plugin-panel-surface')).toBe(KEPT)
    expect(slot?.hasAttribute('data-right-sidebar-panel')).toBe(true)

    await show(KEPT_TOO)
    expect(slotOf(container, KEPT)).toBe(slot)
    expect(slot?.style.display).toBe('none')
    expect(slot?.inert).toBe(true)
    expect(slot?.getAttribute('aria-hidden')).toBe('true')
    expect(slot?.hasAttribute('data-plugin-panel-surface')).toBe(false)
    expect(slot?.hasAttribute('data-right-sidebar-panel')).toBe(false)
    expect(container.querySelectorAll('[data-plugin-panel-surface]')).toHaveLength(1)

    // Each tab key has its own frame; nothing is shared between plugins.
    expect(webviewOf(container, KEPT_TOO)).not.toBe(webviewOf(container, KEPT))
    expect(container.querySelectorAll('webview')).toHaveLength(2)

    await show(KEPT)
    expect(slot?.style.display).toBe('')
    expect(slot?.inert).toBe(false)
    expect(slot?.hasAttribute('aria-hidden')).toBe(false)
  })

  it('keeps one hidden panel: showing a third evicts the one hidden longest ago', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    await show(KEPT_TOO)
    const second = webviewOf(container, KEPT_TOO)
    await show(PLAIN)

    expect(webviewOf(container, KEPT)).toBeNull()
    expect(webviewOf(container, KEPT_TOO)).toBe(second)
    expect(notePanelEvicted.mock.calls).toEqual([[evictionOf('kept', 'limit')]])
  })

  it('logs nothing when a panel that did not opt in closes as it hides', async () => {
    const { show } = mount(PLAIN)
    await settle()
    await show(null)
    await show(KEPT)
    expect(notePanelEvicted).not.toHaveBeenCalled()
  })

  it('moves focus out of a frame before hiding it', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    const frame = frameOf(container, KEPT)
    frame.tabIndex = 0
    frame.focus()
    expect(document.activeElement).toBe(frame)

    await show(null)
    expect(document.activeElement).not.toBe(frame)
    // While hidden, focus that lands in it anyway is handed straight back.
    frame.focus()
    expect(document.activeElement).not.toBe(frame)
  })

  it('closes a hidden panel whose guest goes away, and loads it fresh when shown', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    const frame = webviewOf(container, KEPT)
    await show(null)
    await act(async () => {
      frame?.dispatchEvent(new Event('destroyed'))
    })
    await settle()
    expect(webviewOf(container, KEPT)).toBeNull()
    expect(notePanelEvicted.mock.calls).toEqual([[evictionOf('kept', 'crashed')]])

    await show(KEPT)
    expect(webviewOf(container, KEPT)).not.toBeNull()
    expect(webviewOf(container, KEPT)).not.toBe(frame)
  })

  it('closes a hidden page that misses the slow heartbeat, and logs why', async () => {
    const { container, showNow } = mount(KEPT)
    await settle()
    vi.useFakeTimers()
    const frame = frameOf(container, KEPT)
    await act(async () => {
      frame.dispatchEvent(new Event('dom-ready'))
    })
    // Hidden before the visible deadline: `send` reaches no page, so no pong ever comes.
    act(() => {
      vi.advanceTimersByTime(PANEL_WATCHDOG_PONG_TIMEOUT_MS - 1)
    })
    showNow(null)
    expect(webviewOf(container, KEPT)).toBe(frame)
    act(() => {
      vi.advanceTimersByTime(PANEL_HIDDEN_WATCHDOG_TIMING.pongTimeoutMs)
    })
    vi.useRealTimers()
    await settle()

    expect(webviewOf(container, KEPT)).toBeNull()
    expect(notePanelEvicted.mock.calls).toEqual([[evictionOf('kept', 'unresponsive')]])
  })

  it('does not keep a panel that failed to load', async () => {
    entryFails.add('samples.kept')
    const { container, show } = mount(KEPT)
    await settle()
    expect(container.textContent).toContain('could not be loaded')
    await show(null)
    expect(container.firstElementChild?.childElementCount).toBe(0)
  })

  it('remounts a suspended panel when it is picked again', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    vi.useFakeTimers()
    await act(async () => {
      webviewOf(container, KEPT)?.dispatchEvent(new Event('dom-ready'))
    })
    // `send` reaches no page here, so the first ping goes unanswered and the panel is suspended.
    await act(async () => {
      vi.advanceTimersByTime(PANEL_WATCHDOG_PONG_TIMEOUT_MS)
    })
    expect(container.textContent).toContain('stopped responding')
    vi.useRealTimers()

    await show(KEPT_TOO)
    await show(KEPT)
    expect(container.textContent).not.toContain('stopped responding')
    expect(webviewOf(container, KEPT)).not.toBeNull()
  })

  it('lets a tab drag pass over the shown frame', async () => {
    const { container } = mount(KEPT)
    await settle()
    const frame = frameOf(container, KEPT)
    let release: () => void = () => {}
    act(() => {
      release = acquireWebviewsDragPassthrough()
    })
    expect(frame.style.pointerEvents).toBe('none')
    act(() => release())
    expect(frame.style.pointerEvents).toBe('')
  })

  it('closes a hidden panel whose document changed without drawing the new one', async () => {
    const { container, show } = mount(KEPT)
    await settle()
    const added: Element[] = []
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        added.push(...[...record.addedNodes].filter((node) => node instanceof Element))
      }
    })
    observer.observe(container, { childList: true, subtree: true })
    await show(KEPT_TOO)
    added.length = 0

    entryVersion = 2
    await act(async () => {
      for (const listener of changeListeners) {
        listener()
      }
    })
    await settle()
    observer.disconnect()

    // The kept panel's revision changed while hidden: it is closed, and no replacement frame for
    // it was ever put in the document.
    expect(webviewOf(container, KEPT)).toBeNull()
    expect(added.filter((node) => node.matches('webview[src*="samples.kept"]'))).toEqual([])
  })
})

describe('RetainedPluginPanels hidden time-to-live', () => {
  /** Shows the kept panel, fakes timers, then hides it; `beforeHide` may start a test clock. */
  async function hideKeptPanel(
    now?: () => number,
    beforeHide?: () => void
  ): Promise<{ container: HTMLElement }> {
    const view = mount(KEPT, now)
    await settle()
    vi.useFakeTimers()
    beforeHide?.()
    view.showNow(null)
    expect(webviewOf(view.container, KEPT)).not.toBeNull()
    return view
  }

  it('closes a hidden panel at the time-to-live even if the wall clock steps back', async () => {
    const { container } = await hideKeptPanel()
    vi.setSystemTime(Date.now() - 10 * 60_000)
    act(() => vi.advanceTimersByTime(PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS - 1))
    expect(webviewOf(container, KEPT)).not.toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(webviewOf(container, KEPT)).toBeNull()
    expect(notePanelEvicted.mock.calls).toEqual([[evictionOf('kept', 'timeout')]])
  })

  it('does not close a hidden panel early when the wall clock steps forward', async () => {
    const { container } = await hideKeptPanel()
    vi.setSystemTime(Date.now() + 20 * 60_000)
    act(() => vi.advanceTimersByTime(PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS - 1))
    expect(webviewOf(container, KEPT)).not.toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(webviewOf(container, KEPT)).toBeNull()
  })

  it('rearms when the timer fires before its clock reaches the deadline', async () => {
    // A clock that steps back 5 minutes after the panel hides: the first timer fires early.
    let offset = 0
    let start = 0
    const clock = (): number => Date.now() - start + offset
    const { container } = await hideKeptPanel(clock, () => {
      start = Date.now()
    })
    offset = -5 * 60_000
    act(() => vi.advanceTimersByTime(PLUGIN_PANEL_RETAIN_HIDDEN_TTL_MS))
    expect(webviewOf(container, KEPT)).not.toBeNull()
    act(() => vi.advanceTimersByTime(5 * 60_000 - 1))
    expect(webviewOf(container, KEPT)).not.toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(webviewOf(container, KEPT)).toBeNull()
  })
})
