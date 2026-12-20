// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { getDefaultSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { ChatPromptSuggestionsSetting } from './ChatPromptSuggestionsSetting'

vi.mock('../source-control/SourceControlActionRecipeRow', () => ({
  SourceControlActionRecipeRow: (props: {
    defaultAgentLabel?: string
    defaultAgentSupportText?: string
    onTemplateChange?: (actionId: string, value: string) => void
  }) => (
    <div
      data-testid="prompt-suggestion-recipe-row"
      data-default-agent={props.defaultAgentLabel}
      data-support-text={props.defaultAgentSupportText ?? ''}
    >
      <button
        type="button"
        onClick={() => props.onTemplateChange?.('promptSuggestion', '{basePrompt}\nBe terse.')}
      >
        Edit template
      </button>
    </div>
  )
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

  it('labels default as Chat agent when no CLI args are set and keeps dirty recipe actions reachable when toggled off', () => {
    const baseSettings = createGlobalSettingsFixture({
      nativeChatPromptSuggestionsFallback: true,
      sourceControlAi: {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'codex'
      }
    })
    const { rerender } = render(
      <ChatPromptSuggestionsSetting
        settings={baseSettings}
        updateSettings={vi.fn()}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled
        forceVisible
      />
    )

    const row = screen.getByTestId('prompt-suggestion-recipe-row')
    expect(row.getAttribute('data-default-agent')).toBe('Chat agent')

    fireEvent.click(screen.getByRole('button', { name: 'Edit template' }))
    rerender(
      <ChatPromptSuggestionsSetting
        settings={baseSettings}
        updateSettings={vi.fn()}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled={false}
      />
    )

    expect(screen.getByTestId('prompt-suggestion-recipe-row')).toBeTruthy()
  })

  it('keeps the inherited custom command field editable when custom command is empty and explains model overrides', () => {
    const customSettings = createGlobalSettingsFixture({
      nativeChatPromptSuggestionsFallback: true,
      sourceControlAi: {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'custom',
        customAgentCommand: '',
        actions: {
          ...getDefaultSourceControlAiSettings().actions,
          promptSuggestion: {
            commandInputTemplate: '{basePrompt}',
            agentArgs: '--fast'
          }
        }
      }
    })
    const { rerender } = render(
      <ChatPromptSuggestionsSetting
        settings={customSettings}
        updateSettings={vi.fn()}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled
        forceVisible
      />
    )

    expect(screen.getByLabelText('Custom command')).toBeTruthy()
    expect(
      screen.getByTestId('prompt-suggestion-recipe-row').getAttribute('data-default-agent')
    ).toBe('Custom command')

    const overrideSettings = createGlobalSettingsFixture({
      nativeChatPromptSuggestionsFallback: true,
      sourceControlAi: {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'claude',
        modelOverridesByOperation: {
          promptSuggestion: { selectedModelByAgent: { claude: 'haiku' } }
        },
        actions: {
          ...getDefaultSourceControlAiSettings().actions,
          promptSuggestion: {
            commandInputTemplate: '{basePrompt}',
            agentArgs: '--fast'
          }
        }
      }
    })
    rerender(
      <ChatPromptSuggestionsSetting
        settings={overrideSettings}
        updateSettings={vi.fn()}
        title="Suggested prompts"
        description="Suggest next prompts in an empty composer."
        promptSuggestionsEnabled
        forceVisible
      />
    )

    expect(
      screen.getByTestId('prompt-suggestion-recipe-row').getAttribute('data-support-text')
    ).toBe('Clear CLI arguments and model override to use each chat’s agent.')
  })
})
