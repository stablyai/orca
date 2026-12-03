// @vitest-environment happy-dom

import { Profiler, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { TooltipProvider } from '../../../../ui/tooltip'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

afterEach(cleanup)

const MODELS = {
  claude: ['Opus 5.5', 'Sonnet 5.5'],
  codex: ['GPT-6.2-Sol', 'GPT-6.1 Terra']
} as const

function entry(agent: keyof typeof MODELS, label: string): AgentPickerEntry {
  return {
    agent,
    label,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: { model: MODELS[agent][0] },
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: MODELS[agent].map((id) => ({
        id,
        label: id,
        isDefault: id === MODELS[agent][0],
        efforts: []
      }))
    },
    catalogRead: 'settled'
  }
}

function modelOption(current: string, choices: readonly string[]): SessionOptionDescriptor {
  return {
    id: 'model',
    category: 'model',
    label: 'Model',
    transport: 'agent-session',
    // A switched-to session reports nothing until it starts.
    settable: choices.length > 0,
    valueSource: 'reported',
    kind: {
      type: 'select',
      currentValue: current,
      choices: choices.map((value) => ({ value, label: value }))
    }
  }
}

function Harness({ onCommitRows }: { onCommitRows: (rows: string) => void }) {
  const [state, setState] = useState({
    agent: 'claude',
    snapshot: [modelOption('Opus 5.5', MODELS.claude)]
  })
  const surface: SessionOptionsSurface = {
    getSnapshot: () => state.snapshot,
    subscribe: () => () => {},
    setOption: async () => ({ ok: true, snapshot: state.snapshot }),
    invokeAction: async () => ({ ok: true, snapshot: state.snapshot })
  }
  const harnessSwitch: NativeChatHarnessSwitchControl = {
    activeAgent: state.agent,
    selectedAgent: state.agent,
    pendingSwitch: null,
    switching: false,
    entries: [entry('claude', 'Claude'), entry('codex', 'Codex')],
    // An idle chat switches at once, before the new session reports its options.
    switchTo: async (agent) => {
      setState({ agent, snapshot: [modelOption('', [])] })
      return true
    }
  }
  return (
    <TooltipProvider>
      <Profiler
        id="switcher"
        onRender={() =>
          onCommitRows(
            [...document.querySelectorAll('[data-agent-launch-picker] [cmdk-item]')]
              .map((row) => row.textContent?.trim())
              .join('|')
          )
        }
      >
        <NativeChatSessionOptionPickers
          surface={surface}
          snapshot={state.snapshot}
          isWorking={false}
          harnessSwitch={harnessSwitch}
          defaultOpen
        />
      </Profiler>
    </TooltipProvider>
  )
}

it('a rail switch shows the target list in its first commit and never a placeholder', async () => {
  const commits: string[] = []
  render(<Harness onCommitRows={(rows) => commits.push(rows)} />)
  expect(screen.getByRole('option', { name: 'Opus 5.5' })).toBeTruthy()
  const before = commits.length

  await act(async () => {
    fireEvent.click(screen.getByRole('tab', { name: 'Codex' }))
  })

  const after = commits.slice(before)
  expect(after.length).toBeGreaterThan(0)
  expect(after).toEqual(after.map(() => 'GPT-6.2-Sol|GPT-6.1 Terra'))
  expect(document.body.textContent).not.toMatch(/No models|Available after|Loading models/)
})
