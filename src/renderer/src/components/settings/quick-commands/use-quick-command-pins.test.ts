// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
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
const pin = (commandId: string) => ({ hostId: 'local', commandId })

describe('useQuickCommandPins', () => {
  const saved = { current: getDefaultSettings('/home/person') }
  const get = vi.fn(async () => saved.current)
  const set = vi.fn(async (updates: Partial<GlobalSettings>) => {
    saved.current = { ...saved.current, ...updates }
    return saved.current
  })

  beforeEach(() => {
    saved.current = getDefaultSettings('/home/person')
    vi.stubGlobal('api', { settings: { get, set } })
    useAppStore.setState({ settings: saved.current })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    useAppStore.setState(initial, true)
  })

  it('keeps both prompts pinned one right after the other', async () => {
    const { result } = renderHook(() => useQuickCommandPins('local'))
    result.current.onPinnedChange(prompt('a'), true)
    result.current.onPinnedChange(prompt('b'), true)
    await vi.waitFor(() =>
      expect(saved.current.nativeChatPinnedPrompts).toEqual([pin('a'), pin('b')])
    )
    await vi.waitFor(() =>
      expect(useAppStore.getState().settings?.nativeChatPinnedPrompts).toEqual([pin('a'), pin('b')])
    )
  })

  it('keeps a pin the store missed because another setting was being saved', async () => {
    const { result } = renderHook(() => useQuickCommandPins('local'))
    let finishOther: () => void = () => {}
    set.mockImplementationOnce(async (updates) => {
      saved.current = { ...saved.current, ...updates }
      // A newer write is under way, so the store ignores this one's answer.
      void useAppStore.getState().updateSettings({ nativeChatInlineVisuals: true })
      return saved.current
    })
    set.mockImplementationOnce(
      (updates) =>
        new Promise((resolve) => {
          finishOther = () => {
            saved.current = { ...saved.current, ...updates }
            resolve(saved.current)
          }
        })
    )
    result.current.onPinnedChange(prompt('a'), true)
    result.current.onPinnedChange(prompt('b'), true)
    await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(3))
    finishOther()
    expect(saved.current.nativeChatPinnedPrompts).toEqual([pin('a'), pin('b')])
  })

  it('still pins after the saved settings could not be read', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    get.mockRejectedValueOnce(new Error('unavailable'))
    const { result } = renderHook(() => useQuickCommandPins('local'))
    result.current.onPinnedChange(prompt('a'), true)
    result.current.onPinnedChange(prompt('b'), true)
    await vi.waitFor(() => expect(saved.current.nativeChatPinnedPrompts).toEqual([pin('b')]))
  })
})
