import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../../../test-support/in-memory-async-storage'
import type { MobileDisplayMode } from '../mobile-terminal-model'
import type { MobileSessionTerminalSubscriptionModel } from './use-mobile-session-terminal-subscription'

const memory = vi.hoisted(
  (): { current: ReturnType<typeof createInMemoryAsyncStorage> | null } => ({ current: null })
)
const shellStorageRef = vi.hoisted((): { current: Readonly<Record<string, string>> | null } => ({
  current: null
}))

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage: create } =
    await import('../../../test-support/in-memory-async-storage')
  memory.current = create()
  return { default: memory.current }
})
vi.mock('../../../platform/shell-storage/shell-storage', () => ({
  useShellStorage: () => shellStorageRef.current
}))

import {
  TERMINAL_DISPLAY_MODES_STORAGE_KEY,
  clearTerminalDisplayModePreferences,
  isTerminalDesktopWidthSaved
} from '../../../storage/terminal-display-mode-preferences'
import { useMobileSessionTerminalStreamDisplay } from './use-mobile-session-terminal-stream-display'

describe('useMobileSessionTerminalStreamDisplay', () => {
  let tree: ReactTestRenderer | null = null

  beforeEach(async () => {
    shellStorageRef.current = null
    clearTerminalDisplayModePreferences()
    await memory.current!.removeItem(TERMINAL_DISPLAY_MODES_STORAGE_KEY)
  })

  afterEach(() => {
    act(() => tree?.unmount())
    tree = null
  })

  function mountHook(overrides: {
    sendRequest: ReturnType<typeof vi.fn>
    sessionTabsRef: { current: { id: string; type: string; terminal?: string | null }[] }
    terminalModes?: Map<string, MobileDisplayMode>
  }) {
    let result!: ReturnType<typeof useMobileSessionTerminalStreamDisplay>
    const scope = {
      hostId: 'h1',
      worktreeId: 'wt1',
      client: { sendRequest: overrides.sendRequest },
      activeHandle: 'term-old',
      coveredStreamRevision: 0,
      terminalModes: overrides.terminalModes ?? new Map<string, MobileDisplayMode>(),
      deviceTokenRef: { current: 'dev-1' },
      viewportRef: { current: null },
      terminalUnsubsRef: { current: new Map() },
      subscribingHandlesRef: { current: new Set() },
      leaseOnlyHandlesRef: { current: new Set() },
      webReadyHandlesRef: { current: new Set(['term-old']) },
      sessionTabsRef: overrides.sessionTabsRef,
      activeSessionTab: null,
      nativeChatInputLeaseReady: false,
      showNativeChat: false,
      unsubscribeTerminal: vi.fn(),
      subscribeToTerminal: vi.fn(() => true)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provides every field read by useMobileSessionTerminalStreamDisplay.
    } as unknown as MobileSessionTerminalSubscriptionModel

    function Harness() {
      result = useMobileSessionTerminalStreamDisplay(scope)
      return null
    }

    act(() => {
      tree = create(createElement(Harness))
    })

    return {
      getResult: () => result,
      rerender: () => {
        act(() => {
          tree?.update(createElement(Harness))
        })
      }
    }
  }

  it('persists the toggle using the pre-await tabId even if the handle rotates mid-RPC', async () => {
    let resolveRpc!: (value: { ok: true; result: { mode: 'desktop' } }) => void
    const sendRequest = vi.fn(
      () =>
        new Promise<{ ok: true; result: { mode: 'desktop' } }>((resolve) => {
          resolveRpc = resolve
        })
    )
    const sessionTabsRef = {
      current: [{ id: 'tab-1', type: 'terminal', terminal: 'term-old' as string | null }]
    }
    const mounted = mountHook({
      sendRequest,
      sessionTabsRef,
      terminalModes: new Map([['term-old', 'auto']])
    })

    const togglePromise = mounted.getResult().toggleDisplayMode('term-old')
    // Rotate the tab's terminal handle before the RPC resolves.
    sessionTabsRef.current = [{ id: 'tab-1', type: 'terminal', terminal: 'term-new' }]
    resolveRpc({ ok: true, result: { mode: 'desktop' } })
    await togglePromise

    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab-1')).toBe(true)
  })

  it('does not persist the display mode choice when the RPC is rejected', async () => {
    const sendRequest = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'ERR', message: 'rejected' }
    }))
    const sessionTabsRef = {
      current: [{ id: 'tab-1', type: 'terminal', terminal: 'term-old' as string | null }]
    }
    const mounted = mountHook({
      sendRequest,
      sessionTabsRef,
      terminalModes: new Map([['term-old', 'auto']])
    })

    await mounted.getResult().toggleDisplayMode('term-old')

    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab-1')).toBe(false)
  })

  it('adopts cross-WebView shell storage refreshes while mounted', () => {
    const sendRequest = vi.fn()
    const sessionTabsRef = {
      current: [{ id: 'tab-1', type: 'terminal', terminal: 'term-old' as string | null }]
    }
    shellStorageRef.current = {
      [TERMINAL_DISPLAY_MODES_STORAGE_KEY]: JSON.stringify(['h1\0wt1\0tab-1'])
    }
    const mounted = mountHook({ sendRequest, sessionTabsRef })
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab-1')).toBe(true)

    shellStorageRef.current = {
      [TERMINAL_DISPLAY_MODES_STORAGE_KEY]: JSON.stringify(['h1\0wt1\0tab-2'])
    }
    mounted.rerender()

    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab-1')).toBe(false)
    expect(isTerminalDesktopWidthSaved('h1', 'wt1', 'tab-2')).toBe(true)
  })
})
