import { findOptionOccurrence } from '../../../shared/cli/command-option-occurrence'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  generationOptionTokens,
  type GenerationArgument
} from '../../../shared/source-control/ai/generation/generation-argument'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { TEXT_TASK_DIRECTORY } from '../prompts/source-control-prompt-files'
import type { LocalGenerationTarget } from '../source-control-text-generation-types'

const FREEHAND_VALUE_OPTIONS = [
  '-p',
  '--print',
  '--model',
  '--effort',
  '--provider',
  '--api-base',
  '--api-key-env'
] as const

const FREEHAND_SESSION_FLAGS = ['-c', '--continue', '--resume', '--fork', '--fork-session'] as const

export const FREEHAND_TEXT_TASK_DENY_PRE_BASH_COMMAND =
  'echo "Tool execution is disabled for Orca text generation" >&2; exit 1'

function resolveFreehandHomeBase(
  target: LocalGenerationTarget,
  commandEnv?: Record<string, string>
): string {
  const explicit = (commandEnv?.FREEHAND_HOME ?? target.env?.FREEHAND_HOME)?.trim()
  return explicit || '~/.freehand'
}

function parseUserConfig(raw: string | null): Record<string, unknown> {
  if (raw === null) {
    return {}
  }
  const trimmed = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim()
  if (!trimmed) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error('Freehand config.json could not be parsed for text generation policy')
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Freehand config.json must be a JSON object for text generation policy')
  }
  return parsed
}

/**
 * Stages an isolated temporary FREEHAND_HOME for headless text generation:
 * - copies provider/model settings and optional auth/models metadata
 * - clears project trust, project instructions, and MCP servers
 * - installs a blocking pre_bash hook that rejects every bash tool invocation (Freehand's only tool)
 */
export async function prepareFreehandTextTaskPolicy(
  plan: CommitMessagePlan<GenerationArgument>,
  target: LocalGenerationTarget,
  readOptionalFile: (file: string) => Promise<string | null>
): Promise<CommitMessagePlan<GenerationArgument>> {
  if (
    findOptionOccurrence(
      generationOptionTokens(plan.args),
      FREEHAND_SESSION_FLAGS,
      true,
      FREEHAND_VALUE_OPTIONS,
      0,
      false
    )
  ) {
    throw new Error('Freehand session resume flags cannot be combined with the text task policy')
  }
  const homeBase = resolveFreehandHomeBase(target, plan.env)
  const joinHome = (name: string) =>
    homeBase.endsWith('/') || homeBase.endsWith('\\') ? `${homeBase}${name}` : `${homeBase}/${name}`

  const [configRaw, authRaw, modelsRaw] = await Promise.all([
    readOptionalFile(joinHome('config.json')),
    readOptionalFile(joinHome('auth.json')),
    readOptionalFile(joinHome('models.json'))
  ])
  const userConfig = parseUserConfig(configRaw)
  const sanitizedConfig: Record<string, unknown> = {
    ...userConfig,
    projects: {},
    mcp_servers: {},
    project_instructions: false,
    hooks: {
      pre_bash: [{ command: FREEHAND_TEXT_TASK_DENY_PRE_BASH_COMMAND, timeout_s: 5 }]
    }
  }
  const taskFiles: NonNullable<CommitMessagePlan<GenerationArgument>['taskFiles']> = [
    ...(plan.taskFiles ?? []),
    { name: 'config.json', content: `${JSON.stringify(sanitizedConfig, null, 2)}\n` },
    ...(authRaw !== null ? [{ name: 'auth.json', content: authRaw }] : []),
    ...(modelsRaw !== null ? [{ name: 'models.json', content: modelsRaw }] : [])
  ]
  return {
    ...plan,
    env: {
      ...plan.env,
      FREEHAND_HOME: TEXT_TASK_DIRECTORY
    },
    taskFiles
  }
}
