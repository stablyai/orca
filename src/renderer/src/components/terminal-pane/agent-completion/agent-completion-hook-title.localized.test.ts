// An untyped alert's generic title is main's localized agent label, never an English literal.
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string, fallback: string) =>
    key === 'notifications.agentFallback' ? '代理程式' : fallback
}))

const { hookCompletionTitle } = await import('./agent-completion-hook-title')

describe('hookCompletionTitle', () => {
  it('labels an untyped row with the localized agent fallback', () => {
    expect(hookCompletionTitle({ paneKey: 'tab-1:leaf-1' }, { state: 'blocked', prompt: '' })).toBe(
      '代理程式'
    )
  })

  it("keeps the row's own agent", () => {
    expect(
      hookCompletionTitle(
        { paneKey: 'tab-1:leaf-1' },
        { state: 'blocked', prompt: '', agentType: 'claude' }
      )
    ).toBe('claude')
  })
})
