// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

const switchRelease = vi.hoisted(() => ({ released: false }))
vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => switchRelease.released })
)

afterEach(() => {
  cleanup()
  switchRelease.released = false
})

const model: SessionOptionDescriptor = {
  id: 'model',
  label: 'Model',
  category: 'model',
  transport: 'agent-session',
  settable: true,
  valueSource: 'applied',
  kind: {
    type: 'select',
    currentValue: 'opus',
    choices: [{ value: 'opus', label: 'Opus 5.5' }]
  }
}
const effort: SessionOptionDescriptor = {
  id: 'effort',
  label: 'Effort',
  transport: 'agent-session',
  settable: true,
  valueSource: 'applied',
  kind: {
    type: 'select',
    currentValue: 'medium',
    choices: [{ value: 'medium', label: 'Medium' }]
  }
}

function renderButton(
  snapshot: SessionOptionDescriptor[],
  harnessSwitch: NativeChatHarnessSwitchControl | null = null
): HTMLElement {
  render(
    <TooltipProvider>
      <NativeChatSessionOptionPickers
        surface={{
          getSnapshot: () => snapshot,
          subscribe: () => () => {},
          setOption: async () => ({ snapshot }),
          invokeAction: async () => ({ snapshot })
        }}
        snapshot={snapshot}
        isWorking={false}
        agent="claude"
        harnessSwitch={harnessSwitch}
      />
    </TooltipProvider>
  )
  return screen.getByRole('button')
}

// The icon is the only agent cue once the name leaves the text, so it must not depend on in-chat switching.
it('names the chat agent by icon and accessible name, and starts the name with the visible text', () => {
  const button = renderButton([model, effort])
  const label = button.querySelector('[data-composer-label]')
  expect(label?.textContent).toBe('Opus 5.5Med')
  expect(label?.querySelector('[data-agent-icon="claude"]')).not.toBeNull()
  expect(button.getAttribute('aria-label')).toBe('Opus 5.5 Med, Claude, Model and effort')

  cleanup()
  const noEffort = renderButton([model])
  expect(noEffort.querySelector('[data-composer-label]')?.textContent).toBe('Opus 5.5')
  expect(noEffort.getAttribute('aria-label')).toBe('Opus 5.5, Claude, Model')
})

// A staged switch has no separator either, so a CLI-default effort would read as part of the model name.
it('leaves a CLI-default effort out of a pending switch', () => {
  switchRelease.released = true
  const button = renderButton([model, effort], {
    activeAgent: 'claude',
    selectedAgent: 'opencode',
    pendingSwitch: { agent: 'opencode', model: 'google/Gemini 3 Flash Preview', effort: 'default' },
    switching: false,
    switchTo: async () => true
  })
  expect(button.querySelector('[data-composer-label]')?.textContent).toBe(
    'google/Gemini 3 Flash Preview'
  )
  expect(button.getAttribute('aria-label')).toBe(
    'google/Gemini 3 Flash Preview, OpenCode, Model and effort'
  )
  act(() => {
    fireEvent.focus(button)
  })
  expect(screen.getByRole('tooltip').textContent).toContain(
    'google/Gemini 3 Flash Preview · OpenCode · default'
  )
})
