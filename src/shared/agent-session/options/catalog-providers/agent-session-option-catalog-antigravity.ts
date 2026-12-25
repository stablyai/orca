import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import { removeAgentArgOption } from '../launch/agent-session-option-agent-args'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../agent-launch/startup/tui-agent-startup-shell'
import type { AgentSessionModelOption } from '../model-catalog/agent-session-model-option'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

/** agy lists each level of a model family as "<family>-<level>" or "<family>:<level>". */
export const ANTIGRAVITY_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export type AntigravityEffortLevel = (typeof ANTIGRAVITY_EFFORT_LEVELS)[number]

const ANTIGRAVITY_STATIC_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high'])

export function isAntigravityEffortLevel(value: string): value is AntigravityEffortLevel {
  return ANTIGRAVITY_EFFORT_LEVELS.some((level) => level === value)
}

/** Known agy effort levels outside the static fallback; require host catalog verification. */
export function isAntigravityDiscoveredOnlyEffort(
  value: string | undefined
): value is AntigravityEffortLevel {
  return (
    typeof value === 'string' &&
    isAntigravityEffortLevel(value) &&
    !ANTIGRAVITY_STATIC_EFFORTS.has(value)
  )
}

export const ANTIGRAVITY_LEVEL_SUFFIX = new RegExp(
  `^(.+)[-:](${ANTIGRAVITY_EFFORT_LEVELS.join('|')})$`
)

/** A leveled Antigravity id names its effort, so no separate effort may override it (#45701). */
export function isAntigravityLeveledModel(agent: string, modelId: string): boolean {
  return agent === 'antigravity' && ANTIGRAVITY_LEVEL_SUFFIX.test(modelId)
}

/** A `-<level>` id names its effort, unlike a gateway's `:<level>` id (#66043). */
export function isAntigravityDashLeveledModel(agent: string, model: unknown): boolean {
  return (
    agent === 'antigravity' &&
    typeof model === 'string' &&
    parseAntigravityLevelModelId(model)?.separator === '-'
  )
}

export function parseAntigravityLevelModelId(
  modelId: string
): { family: string; separator: '-' | ':'; level: AntigravityEffortLevel } | null {
  const match = ANTIGRAVITY_LEVEL_SUFFIX.exec(modelId)
  if (!match) {
    return null
  }
  const family = match[1]
  const separator = modelId[family.length] === ':' ? ':' : '-'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: regex only matches ANTIGRAVITY_EFFORT_LEVELS.
  return { family, separator, level: match[2] as AntigravityEffortLevel }
}

/** agy's TUI runs its default model for a leveled id that conflicts with --effort (#39556).
 *  A gateway's `:<level>` id is the model itself, and its family may not be one. */
export function composeAntigravityLaunchModel(modelId: string, effort: unknown): string {
  const parsed = parseAntigravityLevelModelId(modelId)
  return typeof effort === 'string' && parsed?.separator === '-' && parsed.level !== effort
    ? parsed.family
    : modelId
}

/** The efforts a listing offers a model id or its `-<level>` family; undefined where it cannot say
 *  (an unlisted id, an empty or unread menu, or a gateway's `:<level>` models). */
export function antigravityListedEfforts(
  listed: readonly AgentSessionModelOption[],
  modelId: string
): readonly string[] | undefined {
  const parsed = parseAntigravityLevelModelId(modelId)
  const exact = listed.find((row) => row.id === modelId)
  const row = exact ?? listed.find((candidate) => candidate.id === parsed?.family)
  if (!row || row.levelVariants || row.effortsKnown === false || parsed?.separator === ':') {
    return undefined
  }
  if (row.efforts.length) {
    return row.efforts.map(({ value }) => value)
  }
  // A model listed under its leveled id has that level alone.
  return exact && parsed ? [parsed.level] : undefined
}

/** agy parses Go flags, where single- and double-dash spellings are the same flag. */
export const ANTIGRAVITY_MODEL_FLAGS = ['--model', '-model'] as const
export const ANTIGRAVITY_EFFORT_FLAGS = ['--effort', '-effort'] as const

export function removeAntigravityEffortArgs(agentArgs: string, shell: AgentStartupShell): string {
  const tokens = tokenizeStartupCommand(agentArgs, shell)
  if (tokens.ok) {
    const kept = removeAgentArgOption('antigravity', tokens.tokens, ANTIGRAVITY_EFFORT_FLAGS)
    if (kept.length !== tokens.tokens.length) {
      return kept.map((token) => quoteStartupArg(token, shell)).join(' ')
    }
  }
  return agentArgs
}

const ANTIGRAVITY_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ],
    defaultValue: 'high'
  },
  apply: {
    ...agentChoiceCliApply(
      'antigravity',
      [
        {
          kind: 'value',
          names: ANTIGRAVITY_EFFORT_FLAGS,
          lift: 'separate-and-long-equals'
        }
      ],
      '--effort'
    ),
    midSession: { kind: 'command', build: (value) => `/effort ${String(value)}` }
  }
}

export const ANTIGRAVITY_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Model availability is account-scoped; worker-start accepts the slug reported by `agy models`.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'antigravity',
      [
        {
          kind: 'value',
          names: ANTIGRAVITY_MODEL_FLAGS,
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    ),
    midSession: { kind: 'agent-picker', command: '/model' }
  },
  unknownModelOptions: [ANTIGRAVITY_EFFORT],
  composeModelValue: (modelId, values) => composeAntigravityLaunchModel(modelId, values.effort)
}

/** The level agy runs after a model switch (probed on agy 1.5.28): the current one where the new
 *  model offers it, else the nearest lower offered level, else the lowest offered. None for a level
 *  spelled another way. */
export function antigravityCarriedLevel(
  level: string,
  offered: readonly string[]
): string | undefined {
  const order: readonly string[] = ANTIGRAVITY_EFFORT_LEVELS
  if (!order.includes(level)) {
    return undefined
  }
  const ranked = order.filter((entry) => offered.includes(entry))
  const below = ranked.filter((entry) => order.indexOf(entry) <= order.indexOf(level))
  return below.at(-1) ?? ranked[0]
}
