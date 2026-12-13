import { describe, expect, it, vi } from 'vitest'
import { toggleQuickOpenFromShortcut } from './quick-open-command'

type QuickOpenShortcutState = Parameters<typeof toggleQuickOpenFromShortcut>[0]

function makeState(
  overrides: Partial<
    Pick<QuickOpenShortcutState, 'activeModal' | 'activeView' | 'activeWorktreeId'>
  >
) {
  const openModal = vi.fn()
  const closeModal = vi.fn()
  const state: QuickOpenShortcutState = {
    activeModal: 'none',
    activeView: 'terminal',
    activeWorktreeId: 'wt-1',
    openModal,
    closeModal,
    ...overrides
  }
  return { state, openModal, closeModal }
}

describe('toggleQuickOpenFromShortcut', () => {
  it('closes Quick Open when it is already open', () => {
    const { state, openModal, closeModal } = makeState({ activeModal: 'quick-open' })
    toggleQuickOpenFromShortcut(state)
    expect(closeModal).toHaveBeenCalledTimes(1)
    expect(openModal).not.toHaveBeenCalled()
  })

  it('opens Quick Open from the terminal view with an active worktree', () => {
    const { state, openModal, closeModal } = makeState({})
    toggleQuickOpenFromShortcut(state)
    expect(openModal).toHaveBeenCalledWith('quick-open')
    expect(closeModal).not.toHaveBeenCalled()
  })

  it('replaces another open modal with Quick Open', () => {
    const { state, openModal, closeModal } = makeState({ activeModal: 'worktree-palette' })
    toggleQuickOpenFromShortcut(state)
    expect(openModal).toHaveBeenCalledWith('quick-open')
    expect(closeModal).not.toHaveBeenCalled()
  })

  it('does nothing outside the terminal view or without an active worktree', () => {
    for (const { state, openModal, closeModal } of [
      makeState({ activeView: 'settings' }),
      makeState({ activeWorktreeId: null })
    ]) {
      toggleQuickOpenFromShortcut(state)
      expect(openModal).not.toHaveBeenCalled()
      expect(closeModal).not.toHaveBeenCalled()
    }
  })
})
