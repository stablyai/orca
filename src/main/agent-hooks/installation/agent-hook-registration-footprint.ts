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

const COMMAND_FIELDS = ['command', 'bash', 'powershell'] as const

function hasMalformedCommandFields(definition: Record<string, unknown>): boolean {
  if (
    COMMAND_FIELDS.some((field) => field in definition && typeof definition[field] !== 'string')
  ) {
    return true
  }
  return (
    'args' in definition &&
    (!Array.isArray(definition.args) || !definition.args.every((arg) => typeof arg === 'string'))
  )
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
        } else if (
          hasMalformedCommandFields(definition) ||
          (definition.hooks !== undefined &&
            (!Array.isArray(definition.hooks) ||
              definition.hooks.some(
                (hook) => !isPlainObject(hook) || hasMalformedCommandFields(hook)
              )))
        ) {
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
