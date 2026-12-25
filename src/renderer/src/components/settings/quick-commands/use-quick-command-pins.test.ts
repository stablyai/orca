// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { useQuickCommandPins } from './use-quick-command-pins'

const initial = useAppStore.getState()
const prompt = (id: string): TerminalQuickCommand => ({
  id,
  label: id,
  action: 'agent-prompt',
  agent: 'claude',
  prompt: 'Go',
  scope: { type: 'global' }
})

describe('useQuickCommandPins', () => {
  afterEach(() => useAppStore.setState(initial, true))

  it('keeps both prompts pinned one right after the other', async () => {
    // As the real write does: the store changes only once the settings file has.
    const updateSettings = vi.fn(async (updates: object) => {
      await Promise.resolve()
      useAppStore.setState((state) => ({
        settings: state.settings && { ...state.settings, ...updates }
      }))
    })
    useAppStore.setState({ settings: getDefaultSettings('/home/person'), updateSettings })
    const { result } = renderHook(() => useQuickCommandPins('local'))
    result.current.onPinnedChange(prompt('a'), true)
    result.current.onPinnedChange(prompt('b'), true)
    await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(useAppStore.getState().settings?.nativeChatPinnedPrompts).toEqual([
        { hostId: 'local', commandId: 'a' },
        { hostId: 'local', commandId: 'b' }
      ])
    )
  })
})
