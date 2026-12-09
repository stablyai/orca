import { expect, it } from 'vitest'
import { agentLaunchSetupState, agentLaunchSetupSummary } from './agent-launch-setup-state'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { editAgentPickerSpeed } from '../../../../shared/agent-launch/picker/agent-launch-picker-speed'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

const EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' }
]

// Shaped like the host's Claude probe: versioned rows resolve to themselves, aliases to the row they run.
const CLAUDE_PROBE_MODELS = [
  {
    id: 'default',
    label: 'Default',
    isDefault: true,
    resolvedModel: 'claude-opus-5-5',
    efforts: EFFORTS,
    supportsFastMode: true
  },
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    isDefault: false,
    resolvedModel: 'claude-opus-5-5',
    efforts: EFFORTS,
    supportsFastMode: true
  },
  {
    id: 'claude-sonnet-5',
    label: 'Sonnet 5',
    isDefault: false,
    resolvedModel: 'claude-sonnet-5',
    efforts: EFFORTS
  },
  {
    id: 'claude-opus-4-8',
    label: 'Opus 4.8',
    isDefault: false,
    resolvedModel: 'claude-opus-4-8',
    efforts: EFFORTS
  },
  {
    id: 'opus',
    label: 'Opus',
    isDefault: false,
    resolvedModel: 'claude-opus-5-5',
    efforts: EFFORTS,
    supportsFastMode: true
  },
  {
    id: 'sonnet',
    label: 'Sonnet',
    isDefault: false,
    resolvedModel: 'claude-sonnet-5',
    efforts: EFFORTS
  }
]

function pickerFor(agent: TuiAgent) {
  const entry: AgentPickerEntry = {
    agent,
    label: agent,
    rows: [{ kind: 'cli', agent }],
    surfaces: ['terminal'],
    defaultSurface: 'terminal',
    terminal: { options: {} },
    structured: { options: {} },
    arguments: `--settings '{"fastMode":false,"theme":"dark"}'`,
    catalog: { origin: 'probe', models: CLAUDE_PROBE_MODELS, fetchedAt: 0 },
    catalogRead: 'settled'
  }
  const draft: AgentPickerDraft = {
    agent,
    surface: 'terminal',
    choices: { model: 'claude-opus-5-5', options: {} }
  }
  const state = agentLaunchSetupState(entry, draft)
  return {
    models: agentPickerModels(entry, 'terminal'),
    // Option rows rebuild their arg-encoding closures per call, so compare what the picker shows.
    options: CLAUDE_PROBE_MODELS.map(({ id }) =>
      agentPickerEntryOptions(entry, id, 'terminal').map(({ id: option, kind }) => ({
        option,
        kind
      }))
    ),
    rows: state.optionRows,
    fastModeArguments: editAgentPickerSpeed(entry, draft, 'fastMode', 'true').arguments,
    unlistedSummary: agentLaunchSetupSummary(entry, {
      ...draft,
      choices: { model: 'claude-haiku-4-5-20251001', options: {} }
    })
  }
}

it('shows Claude Agent Teams exactly the picker rows and options Claude shows', () => {
  const claude = pickerFor('claude')
  expect(claude.models.filter((model) => model.hidden).map((model) => model.id)).toEqual([
    'opus',
    'sonnet'
  ])
  expect(claude.unlistedSummary[0]).toBe('Haiku 4.5')
  expect(pickerFor('claude-agent-teams')).toEqual(claude)
})
