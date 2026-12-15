// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const activateAndRevealWorkspace = vi.hoisted(() => vi.fn())
const emitCmdJRowIndexJump = vi.hoisted(() => vi.fn())
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({ activateAndRevealWorkspace }))
vi.mock('@/lib/workspace/search/palette/cmd-j-row-index-jump', () => ({ emitCmdJRowIndexJump }))
vi.mock('@/components/sidebar/worktree-list/listing/visible-worktrees', () => ({
  getVisibleWorktreeShortcutTargets: () => [{ id: 'wt-1' }, { id: 'wt-2' }]
}))
vi.mock('./unmounted-workspace-cycle-shortcut', () => ({
  registerUnmountedWorkspaceCycleShortcutListener: () => () => {}
}))

import { useAppStore } from '../../store/index'
import { registerWorkspaceShortcutIpcBridge } from './workspace-shortcut-ipc-bridge'

type Listener = (payload?: unknown) => void
const listeners = new Map<string, Listener>()
let unsubs: (() => void)[] = []

function openModal(): void {
  const backdrop = document.createElement('div')
  backdrop.setAttribute('data-slot', 'dialog-overlay')
  backdrop.setAttribute('data-state', 'open')
  document.body.append(backdrop)
}

function jumpToWorkspace(index: number): void {
  listeners.get('onJumpToWorktreeIndex')?.(index)
}

describe('Cmd+digit workspace jump main forwards', () => {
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
    useAppStore.setState({ activeView: 'terminal', activeModal: 'none' })
    registerWorkspaceShortcutIpcBridge(unsubs)
  })

  afterEach(() => {
    for (const unsub of unsubs) {
      unsub()
    }
    unsubs = []
    listeners.clear()
    document.body.replaceChildren()
    activateAndRevealWorkspace.mockClear()
    emitCmdJRowIndexJump.mockClear()
    vi.unstubAllGlobals()
  })

  it('activates the workspace row without a modal', () => {
    jumpToWorkspace(1)
    expect(activateAndRevealWorkspace).toHaveBeenCalledWith(
      'wt-2',
      expect.objectContaining({ showWorkspaceList: true })
    )
  })

  it('leaves the workspace behind a modal alone', () => {
    openModal()
    jumpToWorkspace(1)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('still routes the digit to the Cmd+J palette rows', () => {
    useAppStore.setState({ activeModal: 'worktree-palette' })
    openModal()
    jumpToWorkspace(1)
    expect(emitCmdJRowIndexJump).toHaveBeenCalledWith(1)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })
})
