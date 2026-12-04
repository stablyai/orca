// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'

afterEach(cleanup)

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

function renderButton(snapshot: SessionOptionDescriptor[]): HTMLElement {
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
