// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dispatchWorkspaceTabCommand = vi.hoisted(() => vi.fn())
const dispatchFloatingWorkspaceGuestClose = vi.hoisted(() => vi.fn())
vi.mock('@/lib/workspace/tabs/workspace-tab-commands', () => ({ dispatchWorkspaceTabCommand }))
vi.mock('@/components/floating-terminal/workspace/floating-workspace-terminal-actions', () => ({
  resolveFloatingWorkspaceBrowserWorkspaceId: () => 'floating-browser-workspace'
}))
vi.mock('@/components/floating-terminal/workspace/floating-workspace-guest-bridge', () => ({
  dispatchFloatingWorkspaceGuestClose,
  dispatchFloatingWorkspaceGuestSelectIndex: vi.fn()
}))

import { registerTabLifecycleIpcBridge } from './tab-lifecycle-ipc-bridge'

type Listener = (payload?: unknown) => void
const listeners = new Map<string, Listener>()
let unsubs: (() => void)[] = []

function emit(name: string, payload?: unknown): void {
  listeners.get(name)?.(payload)
}

function openModal(): void {
  const backdrop = document.createElement('div')
  backdrop.setAttribute('data-slot', 'dialog-overlay')
  backdrop.setAttribute('data-state', 'open')
  document.body.append(backdrop)
}

describe('tab commands main forwards from a focused browser page', () => {
  beforeEach(() => {
    const ui = new Proxy(
      {},
      {
        get: (_target, name: string) => (listener: Listener) => {
          listeners.set(name, listener)
          return () => listeners.delete(name)
        }
      }
    )
    vi.stubGlobal('api', { ...window.api, ui })
    registerTabLifecycleIpcBridge(unsubs)
  })

  afterEach(() => {
    for (const unsub of unsubs) {
      unsub()
    }
    unsubs = []
    listeners.clear()
    document.body.replaceChildren()
    dispatchWorkspaceTabCommand.mockClear()
    dispatchFloatingWorkspaceGuestClose.mockClear()
    vi.unstubAllGlobals()
  })

  function emitTabCommands(): void {
    emit('onCloseActiveTab', { sourceId: 'page-1' })
    emit('onCloseFloatingItem', { sourceId: 'page-1' })
    emit('onSwitchRecentTab')
  }

  it('run without a modal', () => {
    emitTabCommands()
    expect(dispatchWorkspaceTabCommand).toHaveBeenCalledTimes(2)
    expect(dispatchFloatingWorkspaceGuestClose).toHaveBeenCalledTimes(1)
  })

  it('leave the tabs behind a modal alone', () => {
    openModal()
    emitTabCommands()
    expect(dispatchWorkspaceTabCommand).not.toHaveBeenCalled()
    expect(dispatchFloatingWorkspaceGuestClose).not.toHaveBeenCalled()
  })
})
