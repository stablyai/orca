import { assertJsonTextStructureWithinLimits } from '../../../shared/json-stream/json-text-structure-limit'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  MAX_AGENT_STATE_JSON_NESTING_DEPTH,
  MAX_AGENT_STATE_JSON_STRUCTURAL_TOKENS
} from '../../codex/configuration/agent-state-file-reader'
import {
  hookDefinitionHasManagedCommand,
  type ManagedCommandPredicate
} from './commands/managed-hook-command-matching'
import { isPlainObject } from './configuration/hooks-json-read'
import {
  combineAgentHookFootprints,
  readAgentHookFootprintFile,
  type AgentHookFootprint
} from './agent-hook-footprint-file'

const DIRECT_COMMAND_FIELDS = ['command', 'bash', 'powershell'] as const
const CASE_SENSITIVE_HOOK_KEYS = new Set(['command', 'bash', 'powershell', 'args', 'hooks'])

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function hasCaseVariantHookKey(record: Record<string, unknown>): boolean {
  return Object.keys(record).some(
    (key) => key !== key.toLowerCase() && CASE_SENSITIVE_HOOK_KEYS.has(key.toLowerCase())
  )
}

function isSupportedNestedHook(hook: unknown): boolean {
  if (!isPlainObject(hook) || hasCaseVariantHookKey(hook)) {
    return false
  }
  if ('bash' in hook || 'powershell' in hook) {
    return false
  }
  const { type } = hook
  if (type === undefined || type === 'command') {
    if (!isNonEmptyString(hook.command)) {
      return false
    }
    return (
      hook.args === undefined ||
      (Array.isArray(hook.args) && hook.args.every((arg) => typeof arg === 'string'))
    )
  }
  if ('command' in hook || 'args' in hook) {
    return false
  }
  if (type === 'prompt' || type === 'agent') {
    return isNonEmptyString(hook.prompt)
  }
  if (type === 'http') {
    return isNonEmptyString(hook.url)
  }
  return false
}

function isSupportedHookDefinition(definition: Record<string, unknown>): boolean {
  if (hasCaseVariantHookKey(definition) || 'args' in definition) {
    return false
  }
  const presentDirectCommands = DIRECT_COMMAND_FIELDS.filter((field) => field in definition)
  if (presentDirectCommands.some((field) => !isNonEmptyString(definition[field]))) {
    return false
  }
  const hasNestedHooks = 'hooks' in definition
  if (
    hasNestedHooks &&
    (!Array.isArray(definition.hooks) || !definition.hooks.every(isSupportedNestedHook))
  ) {
    return false
  }
  if (presentDirectCommands.length > 0) {
    return definition.type === undefined || definition.type === 'command'
  }
  if (hasNestedHooks) {
    return definition.type === undefined
  }
  if (definition.type === 'prompt' || definition.type === 'agent') {
    return isNonEmptyString(definition.prompt)
  }
  if (definition.type === 'http') {
    return isNonEmptyString(definition.url)
  }
  return false
}

export function inspectHookEventRegistrations(
  hooks: unknown,
  matches: ManagedCommandPredicate
): AgentHookFootprint {
  if (hooks === undefined) {
    return 'absent'
  }
  if (!isPlainObject(hooks)) {
    return 'unknown'
  }
  const groups = Object.values(hooks)
  function* inspectGroups(): Iterable<AgentHookFootprint> {
    for (const definitions of groups) {
      if (!Array.isArray(definitions)) {
        yield 'unknown'
        continue
      }
      for (const definition of definitions) {
        if (!isPlainObject(definition)) {
          yield 'unknown'
        } else if (hookDefinitionHasManagedCommand(definition, matches)) {
          yield 'present'
        } else if (!isSupportedHookDefinition(definition)) {
          yield 'unknown'
        }
      }
    }
  }
  return combineAgentHookFootprints(inspectGroups())
}

export function readHookJsonFootprint(
  path: string,
  inspect: (config: Record<string, unknown>) => AgentHookFootprint
): AgentHookFootprint {
  return readAgentHookFootprintFile(path, (text) => {
    assertJsonTextStructureWithinLimits(text, {
      structuralTokens: MAX_AGENT_STATE_JSON_STRUCTURAL_TOKENS,
      nestingDepth: MAX_AGENT_STATE_JSON_NESTING_DEPTH
    })
    const config: unknown = JSON.parse(withoutByteOrderMark(text))
    return isPlainObject(config) ? inspect(config) : 'unknown'
  })
}
