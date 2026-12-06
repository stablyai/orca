// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { ChatPromptSuggestionsSetting } from './ChatPromptSuggestionsSetting'

vi.mock('../source-control/SourceControlActionRecipeRow', () => ({
  SourceControlActionRecipeRow: () => <div data-testid="prompt-suggestion-recipe-row" />
}))

afterEach(() => {
  cleanup()
})

describe('ChatPromptSuggestionsSetting', () => {
  it('keeps fallback opt-in off by default and reveals the recipe row only when opted in', () => {
    const updateSettings = vi.fn()
    const baseSettings = createGlobalSettingsFixture()

    const { rerender } = render(
      <ChatPromptSuggestionsSetting
        settings={baseSettings}
        updateSettings={updateSettings}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled
      />
    )

    const fallbackSwitch = screen.getByRole('switch', {
      name: 'Suggest follow-ups for Antigravity and other agents'
    })
    expect(fallbackSwitch.getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByTestId('prompt-suggestion-recipe-row')).toBeNull()

    fireEvent.click(fallbackSwitch)
    expect(updateSettings).toHaveBeenCalledWith({ nativeChatPromptSuggestionsFallback: true })

    rerender(
      <ChatPromptSuggestionsSetting
        settings={{ ...baseSettings, nativeChatPromptSuggestionsFallback: true }}
        updateSettings={updateSettings}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }))
    expect(screen.getByTestId('prompt-suggestion-recipe-row')).toBeTruthy()
  })

  it('hides fallback controls when Suggested prompts itself is off', () => {
    render(
      <ChatPromptSuggestionsSetting
        settings={createGlobalSettingsFixture({ nativeChatPromptSuggestionsFallback: true })}
        updateSettings={vi.fn()}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled={false}
      />
    )

    expect(
      screen.queryByRole('switch', {
        name: 'Suggest follow-ups for Antigravity and other agents'
      })
    ).toBeNull()
  })
})
