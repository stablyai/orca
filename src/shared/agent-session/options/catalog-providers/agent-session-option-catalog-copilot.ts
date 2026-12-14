import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

export const COPILOT_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

const COPILOT_EFFORT_LABELS: Record<(typeof COPILOT_EFFORT_LEVELS)[number], string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

const isCopilotEffortLevel = (value: string): boolean =>
  COPILOT_EFFORT_LEVELS.some((level) => level === value)

// Copilot models vary by plan and enterprise policy; ACP discovery supplies live rows while
// this launch catalog supplies CLI flags (`--model`, `--reasoning-effort`) and worker-start support.
export const COPILOT_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'copilot',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  ),
  unknownModelOptions: [
    {
      id: 'effort',
      label: 'Reasoning effort',
      category: 'thought_level',
      kind: {
        type: 'select',
        choices: COPILOT_EFFORT_LEVELS.map((value) => ({
          value,
          label: COPILOT_EFFORT_LABELS[value]
        })),
        // Copilot's own config decides effort when none is requested.
        defaultValue: ''
      },
      apply: agentChoiceCliApply(
        'copilot',
        [
          {
            kind: 'value',
            names: ['--reasoning-effort'],
            lift: 'separate-and-long-equals',
            recognizes: isCopilotEffortLevel
          }
        ],
        '--reasoning-effort'
      )
    }
  ]
}
