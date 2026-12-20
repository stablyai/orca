import { parse as parseJson, type ParseError } from 'jsonc-parser'
import { z } from 'zod'
import { findOptionOccurrence } from '../../../shared/cli/command-option-occurrence'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ANTIGRAVITY_VALUE_OPTIONS } from '../../../shared/source-control/ai/generation/antigravity-recipe-options'
import { compactRecipeOptions } from '../../../shared/source-control/ai/generation/commit-message-generation-options'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  generationOptionTokens,
  type GenerationArgument
} from '../../../shared/source-control/ai/generation/generation-argument'

const object = lazyZodSchema(() => z.record(z.string(), z.unknown()))
const strings = lazyZodSchema(() => z.array(z.string()))
const AG_DENIES = [
  'write_file(*)',
  'command(*)',
  'mcp(*)',
  'read_url(*)',
  'execute_url(*)',
  'unsandboxed(*)'
]
const AG_TOOL_FREE_DENIES = ['read_file(*)', ...AG_DENIES]

export const HAS_ANTIGRAVITY_SETTINGS_FLAG = /^\s*--settings(?:[= \t]|$)/m
export const HAS_ANTIGRAVITY_MODE_FLAG = /^\s*--mode(?:[= \t]|$)/m
export const HAS_ANTIGRAVITY_DISABLE_SLASH_COMMANDS_FLAG =
  /^\s*--disable-slash-commands(?:[= \t]|$)/m

function jsonObject(text: string): Record<string, unknown> {
  const errors: ParseError[] = []
  const value: unknown = parseJson(text.replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true
  })
  if (errors.length) {
    throw new Error('Invalid text task settings')
  }
  return object.parse(value)
}

function antigravityArgStart(tokens: readonly string[]): number {
  const printIndex = tokens.indexOf('--print=')
  return printIndex === -1 ? 0 : tokens.lastIndexOf('--', printIndex) + 1
}

function insertAntigravitySettings(
  args: GenerationArgument[],
  composed: Record<string, unknown>
): GenerationArgument[] {
  const start = antigravityArgStart(generationOptionTokens(args))
  const compacted = compactRecipeOptions(
    args.slice(start),
    ['--settings', '-settings'],
    ANTIGRAVITY_VALUE_OPTIONS
  )
  const terminator = generationOptionTokens(compacted).indexOf('--')
  const settingsPair: GenerationArgument[] = [
    '--settings',
    { value: JSON.stringify(composed), literal: true as const }
  ]
  const agyArgs =
    terminator === -1
      ? [...compacted, ...settingsPair]
      : [...compacted.slice(0, terminator), ...settingsPair, ...compacted.slice(terminator)]
  return [...args.slice(0, start), ...agyArgs]
}

export async function prepareAntigravityTextTaskPolicy(
  plan: CommitMessagePlan<GenerationArgument>,
  readRecipe: (file: string) => Promise<string>,
  options: { toolFree: boolean; supportsMode: boolean; supportsDisableSlashCommands: boolean }
): Promise<CommitMessagePlan<GenerationArgument>> {
  if (options.toolFree) {
    return {
      ...plan,
      args: insertAntigravitySettings(plan.args, {
        ...(options.supportsMode ? { agentMode: '' } : {}),
        toolPermission: 'strict',
        allowNonWorkspaceAccess: false,
        ...(options.supportsDisableSlashCommands ? { disableSlashCommands: true } : {}),
        permissions: { allow: [], ask: [], deny: [...AG_TOOL_FREE_DENIES] }
      })
    }
  }
  let settings: Record<string, unknown> = {}
  const optionTokens = generationOptionTokens(plan.args)
  let cursor = antigravityArgStart(optionTokens)
  for (;;) {
    const option = findOptionOccurrence(
      optionTokens,
      ['--settings', '-settings'],
      true,
      ANTIGRAVITY_VALUE_OPTIONS,
      cursor,
      'required'
    )
    if (!option) {
      break
    }
    if (!option.value) {
      throw new Error('Missing text task settings')
    }
    const next = jsonObject(
      option.value.trimStart().startsWith('{') ? option.value : await readRecipe(option.value)
    )
    const previousPermissions = object.parse(settings.permissions ?? {})
    const nextPermissions = object.parse(next.permissions ?? {})
    settings = {
      ...settings,
      ...next,
      permissions: {
        ...previousPermissions,
        ...nextPermissions,
        ...Object.fromEntries(
          ['allow', 'ask', 'deny'].map((key) => [
            key,
            [
              ...new Set([
                ...strings.parse(previousPermissions[key] ?? []),
                ...strings.parse(nextPermissions[key] ?? [])
              ])
            ]
          ])
        )
      }
    }
    cursor = option.index + option.consumed
  }
  const permissions = object.parse(settings.permissions ?? {})
  const allow = strings.parse(permissions.allow ?? [])
  const deny = strings.parse(permissions.deny ?? [])
  return {
    ...plan,
    args: insertAntigravitySettings(plan.args, {
      ...settings,
      ...(options.supportsMode ? { agentMode: '' } : {}),
      toolPermission: 'request-review',
      allowNonWorkspaceAccess: true,
      permissions: {
        ...permissions,
        allow: [...new Set([...allow, 'read_file(*)'])],
        deny: [...new Set([...deny, ...AG_DENIES])]
      }
    })
  }
}
