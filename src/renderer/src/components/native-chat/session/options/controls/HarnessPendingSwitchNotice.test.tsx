// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SNAPSHOT: SessionOptionDescriptor[] = [
  {
    id: 'model',
    category: 'model',
    label: 'Model',
    settable: true,
    valueSource: 'reported',
    transport: 'agent-session',
    kind: {
      type: 'select',
      currentValue: 'sonnet',
      choices: [{ value: 'sonnet', label: 'Sonnet 5.5' }]
    }
  }
]

const SURFACE: SessionOptionsSurface = {
  getSnapshot: () => SNAPSHOT,
  subscribe: () => () => {},
  setOption: async () => ({ snapshot: SNAPSHOT }),
  invokeAction: async () => ({ snapshot: SNAPSHOT })
}

function makeControl(hidePendingSwitchNotice: boolean): NativeChatHarnessSwitchControl {
  return {
    activeAgent: 'claude',
    selectedAgent: 'codex',
    pendingSwitch: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
    pickedTargetSelection: { agent: 'codex', options: { model: 'gpt-6.3-astra', effort: 'high' } },
    switching: false,
    hidePendingSwitchNotice,
    switchTo: async () => true
  }
}

it('hides the pending-switch footer and pill hint before any turn exists, and shows them once a turn exists', () => {
  const hidden = makeControl(true)
  const { rerender } = render(
    <TooltipProvider>
      <HarnessPendingSwitchNotice harnessSwitch={hidden} onNotePick={() => {}} />
      <NativeChatSessionOptionPickers
        surface={SURFACE}
        snapshot={SNAPSHOT}
        isWorking={false}
        harnessSwitch={hidden}
      />
    </TooltipProvider>
  )
  expect(screen.queryByText('Switches to Codex for your next message')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  const hiddenTrigger = screen.getByRole('button', { name: /gpt-6\.3-astra.*Codex/ })
  expect(hiddenTrigger.getAttribute('aria-description')).toBe('High')

  const shown = makeControl(false)
  rerender(
    <TooltipProvider>
      <HarnessPendingSwitchNotice harnessSwitch={shown} onNotePick={() => {}} />
      <NativeChatSessionOptionPickers
        surface={SURFACE}
        snapshot={SNAPSHOT}
        isWorking={false}
        harnessSwitch={shown}
      />
    </TooltipProvider>
  )
  expect(screen.getByText('Switches to Codex for your next message')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  const shownTrigger = screen.getByRole('button', { name: /gpt-6\.3-astra.*Codex/ })
  expect(shownTrigger.getAttribute('aria-description')).toBe(
    'High. Switches to Codex for your next message'
  )
})
