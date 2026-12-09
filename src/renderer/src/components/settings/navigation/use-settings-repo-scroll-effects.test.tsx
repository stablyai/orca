// @vitest-environment happy-dom

import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSettingsRepoScrollEffects } from './use-settings-repo-scroll-effects'
import type { SettingsStoreModel } from '../page/use-settings-store-model'
import type { SettingsInteractionController } from '../page/use-settings-interaction-controller'
import type { SettingsNavigationModel } from './use-settings-navigation-model'
import type { SettingsTerminalModel } from '../page/use-settings-terminal-model'
import { AGENT_SETTINGS_TARGET_WAIT_MS } from '../agents/agent-settings-navigation'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const TARGET_TITLE = 'Delete Orca chats when a workspace is deleted'
const TARGET_ID = `settings-title:${TARGET_TITLE}`

function renderAgentsDeepLink(options?: {
  inventoryState?: 'pending' | 'ready' | 'failed'
  targetId?: string
  targetTop?: number
}) {
  const scrollToCalls: number[] = []
  let currentTop = options?.targetTop ?? 120
  const setHighlightedSettingsTarget = vi.fn()
  const setActiveSectionId = vi.fn()
  const setPendingNavRequestTick = vi.fn()
  const pendingNavSectionRef = { current: 'agents' as string | null }
  const pendingScrollTargetRef = { current: (options?.targetId ?? TARGET_ID) as string | null }
  const pendingFocusTargetRef = { current: null as string | null }

  function Harness({
    inventoryState,
    tick
  }: {
    inventoryState: 'pending' | 'ready' | 'failed'
    tick: number
  }) {
    const contentScrollRef = useRef<HTMLDivElement | null>(null)
    const pendingScrollTargetWatchRef = useRef<{ cancel: () => void } | null>(null)
    const pendingSubsectionScrollFrameRef = useRef<number | null>(null)
    const pendingFocusWatchRef = useRef<{ cancel: () => void } | null>(null)
    const repoHooksRequestSeqRef = useRef(0)

    const model = {
      activeSectionId: 'agents',
      generalSubPage: 'general',
      setGeneralSubPage: vi.fn(),
      setHighlightedSettingsTarget,
      pendingNavRequestTick: tick,
      repos: [],
      setActiveSectionId,
      setPendingNavRequestTick,
      setRepoHooksMap: vi.fn(),
      setSettingsSearchQuery: vi.fn(),
      settingsSearchQuery: ''
    } as unknown as SettingsStoreModel

    const interactions = {
      contentScrollRef,
      pendingNavSectionRef,
      pendingScrollTargetRef,
      pendingScrollTargetWatchRef,
      pendingSubsectionScrollFrameRef,
      pendingFocusTargetRef,
      pendingFocusWatchRef,
      repoHooksRequestSeqRef
    } as unknown as SettingsInteractionController

    const navigation = {
      visibleNavSections: [{ id: 'agents', group: 'capabilities' }],
      visibleSectionIds: new Set(['agents'])
    } as unknown as SettingsNavigationModel

    const terminal = { neededRepos: [] } as unknown as SettingsTerminalModel

    useSettingsRepoScrollEffects(model, interactions, navigation, terminal)

    return (
      <div
        ref={(node) => {
          contentScrollRef.current = node
          if (node) {
            Object.defineProperty(node, 'scrollHeight', { value: 2400, configurable: true })
            Object.defineProperty(node, 'clientHeight', { value: 600, configurable: true })
            node.getBoundingClientRect = () =>
              ({ top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600 }) as DOMRect
            node.scrollTo = ((arg?: ScrollToOptions | number) => {
              const top = typeof arg === 'number' ? arg : (arg?.top ?? 0)
              node.scrollTop = top
              scrollToCalls.push(top)
            }) as typeof node.scrollTo
          }
        }}
      >
        <section data-agent-inventory-state={inventoryState} />
        <div
          data-settings-search-title={TARGET_TITLE}
          ref={(node) => {
            if (node) {
              node.getBoundingClientRect = () => {
                const top = currentTop - (contentScrollRef.current?.scrollTop ?? 0)
                return {
                  top,
                  bottom: top + 48,
                  left: 0,
                  right: 760,
                  width: 760,
                  height: 48
                } as DOMRect
              }
            }
          }}
        >
          {TARGET_TITLE}
        </div>
      </div>
    )
  }

  const rendered = render(
    <Harness inventoryState={options?.inventoryState ?? 'pending'} tick={0} />
  )

  return {
    ...rendered,
    scrollToCalls,
    setHighlightedSettingsTarget,
    pendingScrollTargetRef,
    setTargetTop(top: number) {
      currentTop = top
    },
    setInventoryState(state: 'pending' | 'ready' | 'failed', tick = 0) {
      rendered.rerender(<Harness inventoryState={state} tick={tick} />)
    }
  }
}

describe('useSettingsRepoScrollEffects (agents pane title deep links)', () => {
  it('waits for agent inventory layout to settle before scrolling to a title target below it', async () => {
    vi.useFakeTimers()
    const harness = renderAgentsDeepLink({ inventoryState: 'pending', targetTop: 120 })

    // While inventory is pending, the target must not be highlighted or dropped early.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(harness.setHighlightedSettingsTarget).not.toHaveBeenCalled()
    expect(harness.pendingScrollTargetRef.current).toBe(TARGET_ID)
    expect(harness.scrollToCalls).toEqual([0])

    // Agent list finishes loading and pushes the target row down to 920px.
    harness.setTargetTop(920)
    harness.setInventoryState('ready')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(harness.setHighlightedSettingsTarget).toHaveBeenCalledWith({ id: TARGET_ID })
    expect(harness.pendingScrollTargetRef.current).toBeNull()
    expect(harness.scrollToCalls.at(-1)).toBe(904)
  })

  it('still scrolls to a non-agent-row title target when agent inventory fails', async () => {
    vi.useFakeTimers()
    const harness = renderAgentsDeepLink({ inventoryState: 'pending', targetTop: 480 })

    harness.setInventoryState('failed')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(harness.setHighlightedSettingsTarget).toHaveBeenCalledWith({ id: TARGET_ID })
    expect(harness.pendingScrollTargetRef.current).toBeNull()
    expect(harness.scrollToCalls.at(-1)).toBe(464)
  })

  it('falls back to scrolling on timeout if agent inventory never leaves pending', async () => {
    vi.useFakeTimers()
    const harness = renderAgentsDeepLink({ inventoryState: 'pending', targetTop: 320 })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(AGENT_SETTINGS_TARGET_WAIT_MS + 100)
    })

    expect(harness.setHighlightedSettingsTarget).toHaveBeenCalledWith({ id: TARGET_ID })
    expect(harness.pendingScrollTargetRef.current).toBeNull()
    expect(harness.scrollToCalls.at(-1)).toBe(304)
  })

  it('cancels the pending wait without scrolling when the target changes mid-wait', async () => {
    vi.useFakeTimers()
    const harness = renderAgentsDeepLink({ inventoryState: 'pending', targetTop: 320 })

    // User navigates elsewhere while inventory is still pending.
    harness.pendingScrollTargetRef.current = null
    harness.setInventoryState('ready', 1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })

    expect(harness.setHighlightedSettingsTarget).not.toHaveBeenCalled()
    expect(harness.scrollToCalls).toEqual([0])
  })
})
