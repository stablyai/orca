import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from './agent-session-option-catalog-types'
import { englishTranslate, type CopyTranslate } from '../../../i18n/english-translate'
import {
  agentChoiceCliApply,
  agentChoiceConfigCanonicalString
} from '../../../agent-launch/choices/agent-choice-cli-apply'
import { parseCodexModelId } from '../model-catalog/codex-provider-model'
import {
  CLAUDE_MODEL_LIST_ARGS,
  CLAUDE_MODEL_LIST_STDIN,
  parseClaudeModelList
} from '../model-catalog/claude-model-list-probe'

const STANDARD_EFFORT_CHOICES = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' }
]

const EXTENDED_EFFORT_CHOICES = [
  ...STANDARD_EFFORT_CHOICES,
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' }
]

function claudeEffort(extended: boolean): CatalogOption {
  return claudeEffortWithChoices(extended ? EXTENDED_EFFORT_CHOICES : STANDARD_EFFORT_CHOICES)
}

function claudeEffortWithChoices(
  choices: typeof EXTENDED_EFFORT_CHOICES,
  defaultValue = 'high'
): CatalogOption {
  return {
    id: 'effort',
    label: 'Effort',
    category: 'thought_level',
    kind: {
      type: 'select',
      choices,
      defaultValue: choices.some((choice) => choice.value === defaultValue)
        ? defaultValue
        : (choices[0]?.value ?? defaultValue)
    },
    apply: {
      ...agentChoiceCliApply(
        'claude',
        [
          {
            kind: 'value',
            names: ['--effort'],
            lift: 'separate-and-long-equals'
          }
        ],
        '--effort'
      ),
      midSession: { kind: 'command', build: (value) => `/effort ${String(value)}` }
    }
  }
}

export function createClaudeCatalogOptions(args: {
  effortLevelIds: readonly string[]
  supportsFastMode?: boolean
}): CatalogOption[] {
  const effortChoices = EXTENDED_EFFORT_CHOICES.filter((choice) =>
    args.effortLevelIds.includes(choice.value)
  )
  return [
    ...(effortChoices.length > 0 ? [claudeEffortWithChoices(effortChoices)] : []),
    ...(args.supportsFastMode ? [CLAUDE_FAST_MODE] : [])
  ]
}

function parseClaudeCatalogModels(stdout: string): CatalogModel[] {
  return parseClaudeModelList(stdout).map((model) => {
    return {
      id: model.id,
      label: model.label,
      ...(model.description ? { description: model.description } : {}),
      ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {}),
      ...(model.isDefault ? { isDefault: true } : {}),
      options: createClaudeCatalogOptions({
        effortLevelIds: model.effortLevels,
        supportsFastMode: model.supportsFastMode
      })
    }
  })
}

const CLAUDE_FAST_MODE: CatalogOption = {
  id: 'fastMode',
  label: 'Fast mode',
  category: 'mode',
  kind: { type: 'boolean', defaultValue: false },
  apply: {
    ...agentChoiceCliApply(
      'claude',
      [{ kind: 'settings', names: ['--settings'], key: 'fastMode', lift: 'merged-json' }],
      '--settings'
    ),
    midSession: { kind: 'toggle-command', command: '/fast' }
  }
}

const CLAUDE_BUILTIN_MODEL_DESCRIPTIONS = {
  fable: 'Most capable for the hardest, longest-running tasks',
  opus: 'Best for everyday, complex tasks',
  sonnet: 'Efficient for routine tasks',
  haiku: 'Fastest for quick answers'
} as const

export const CLAUDE_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Use CLI family aliases/labels across versions; pinned names mislabel older hosts and break header/model-echo matching. listModels supplies exact host names.
  models: [
    {
      id: 'fable',
      label: 'Fable',
      description: CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.fable,
      options: [claudeEffort(true)]
    },
    {
      id: 'opus',
      label: 'Opus',
      description: CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.opus,
      options: [claudeEffort(true), CLAUDE_FAST_MODE]
    },
    {
      id: 'sonnet',
      label: 'Sonnet',
      description: CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.sonnet,
      isDefault: true,
      options: [claudeEffort(true)]
    },
    {
      id: 'haiku',
      label: 'Haiku',
      description: CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.haiku,
      // Haiku's own default: older hosts are sent it when no effort is picked.
      options: [claudeEffortWithChoices(EXTENDED_EFFORT_CHOICES, 'medium')]
    }
  ],
  modelApply: {
    ...agentChoiceCliApply(
      'claude',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    ),
    midSession: {
      kind: 'command',
      build: (value) => `/model ${String(value)}`,
      pickerCommand: '/model',
      // Detect the actual cached-history confirmation prompt so ordinary model changes stay in native chat.
      detectAgentInteraction: 'claude-model-switch-confirmation'
    }
  },
  unknownModelOptions: [claudeEffort(true), CLAUDE_FAST_MODE],
  listModels: {
    command: `echo '${CLAUDE_MODEL_LIST_STDIN.trim()}' | claude ${CLAUDE_MODEL_LIST_ARGS.join(' ')}`,
    parse: parseClaudeCatalogModels
  }
}

const CODEX_EFFORT_CHOICES = [
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
  { value: 'ultra', label: 'Ultra' },
  { value: 'persistent', label: 'Persistent' }
]

// Why: Codex can clamp higher values, so expose only each model's advertised levels.
function codexEffort(ceiling: 'xhigh' | 'max' | 'ultra' | 'persistent'): CatalogOption {
  const ceilingIndex = CODEX_EFFORT_CHOICES.findIndex((choice) => choice.value === ceiling)
  return {
    id: 'effort',
    label: 'Reasoning effort',
    category: 'thought_level',
    kind: {
      type: 'select',
      choices: CODEX_EFFORT_CHOICES.slice(0, ceilingIndex + 1),
      defaultValue: 'medium'
    },
    apply: {
      ...agentChoiceCliApply(
        'codex',
        [
          {
            kind: 'config',
            names: ['-c', '--config'],
            key: 'model_reasoning_effort',
            lift: 'codex-bare-string'
          },
          { kind: 'value', names: ['--reasoning-effort'], lift: 'never' }
        ],
        '-c'
      ),
      midSession: { kind: 'agent-picker', command: '/model', delivery: 'type' }
    }
  }
}

const CODEX_SERVICE_TIER: CatalogOption = {
  id: 'serviceTier',
  label: 'Speed',
  category: 'mode',
  kind: { type: 'select', choices: [], defaultValue: 'default' },
  apply: agentChoiceCliApply(
    'codex',
    [{ kind: 'config', names: ['-c', '--config'], key: 'service_tier', lift: 'codex-bare-string' }],
    '-c'
  )
}

export const CODEX_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  hostListingNamesConfiguredModel: true,
  // Auth scopes Codex access; keep a short seed and admit unknown persisted IDs.
  models: [
    {
      id: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol',
      options: [codexEffort('ultra')]
    },
    {
      id: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra',
      options: [codexEffort('ultra')]
    },
    {
      id: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna',
      options: [codexEffort('max')]
    },
    { id: 'gpt-5.5', label: 'GPT-5.5', options: [codexEffort('xhigh')] },
    {
      id: 'gpt-5.2-codex',
      label: 'GPT-5.2 Codex',
      options: [codexEffort('xhigh')]
    }
  ],
  modelApply: {
    ...agentChoiceCliApply(
      'codex',
      [
        {
          kind: 'value',
          names: ['-m', '--model'],
          lift: 'separate-and-long-equals'
        },
        { kind: 'config', names: ['-c', '--config'], key: 'model', lift: 'codex-bare-string' }
      ],
      '-m'
    ),
    // A configured pick launches on its own provider; a bare id keeps the account's.
    launchArgs: (value) => {
      const { model, provider } = parseCodexModelId(String(value))
      const providerArgs = provider
        ? [
            '-c',
            `model_provider=${agentChoiceConfigCanonicalString(provider) ?? JSON.stringify(provider)}`
          ]
        : []
      return ['-m', model, ...providerArgs]
    },
    // Codex treats multi-character writes as paste; type the command and let its picker select an account-supported model.
    midSession: { kind: 'agent-picker', command: '/model', delivery: 'type' }
  },
  // New models may support efforts up to persistent; unsupported efforts fall back to the model default instead of failing.
  unknownModelOptions: [codexEffort('persistent'), CODEX_SERVICE_TIER],
  // Models accept 'none' (reasoning off) at launch without listing it in the effort picker menu.
  unknownModelLaunchOnlyEfforts: ['none']
}

export function translateClaudeBuiltinModelDescription(
  modelId: string,
  description: string | undefined,
  t: CopyTranslate = englishTranslate
): string | undefined {
  if (!description) {
    return description
  }
  switch (modelId) {
    case 'fable':
      return description === CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.fable
        ? t(
            'agentOptions.modelDescription.claudeFable',
            'Most capable for the hardest, longest-running tasks'
          )
        : description
    case 'opus':
      return description === CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.opus
        ? t('agentOptions.modelDescription.claudeOpus', 'Best for everyday, complex tasks')
        : description
    case 'sonnet':
      return description === CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.sonnet
        ? t('agentOptions.modelDescription.claudeSonnet', 'Efficient for routine tasks')
        : description
    case 'haiku':
      return description === CLAUDE_BUILTIN_MODEL_DESCRIPTIONS.haiku
        ? t('agentOptions.modelDescription.claudeHaiku', 'Fastest for quick answers')
        : description
    default:
      return description
  }
}
