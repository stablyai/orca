import { applyEdits, modify, parseTree } from 'jsonc-parser'
import {
  hookDefinitionHasManagedCommand,
  removeManagedCommands
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import type {
  HookDefinition,
  HooksConfig
} from '../agent-hooks/installation/configuration/hook-config-schema'
import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_HOOK_BUNDLE_NAME,
  type AntigravityEvent
} from './hook-events'
import { createAntigravityManagedCommandMatcher, getBundle } from './hooks-json-bundle'
import {
  findActiveJsonNode,
  removeJsonProperty
} from '../mcp-servers/agent-configs/json-property-removal'

export function refreshAntigravityHookEntries(
  raw: string,
  config: HooksConfig,
  commandForEvent: (event: AntigravityEvent) => string
): { serialized: string; managedHooksPresent: boolean } {
  const isManaged = createAntigravityManagedCommandMatcher()
  let serialized = raw
  let managedHooksPresent = false
  const edit = (path: (string | number)[], value: unknown): void => {
    let node = parseTree(serialized)
    for (const key of path) {
      node = typeof key === 'number' ? node?.children?.[key] : findActiveJsonNode(node, [key])
    }
    if (!node) {
      return
    }
    if (value !== undefined) {
      serialized = applyEdits(serialized, [
        { offset: node.offset, length: node.length, content: JSON.stringify(value) }
      ])
      return
    }
    const parent = node.parent?.type === 'property' ? node.parent.parent : node.parent
    if (!parent) {
      return
    }
    const text = serialized.slice(parent.offset, parent.offset + parent.length)
    const key = path.at(-1)!
    const edited =
      typeof key === 'string'
        ? removeJsonProperty(text, [key])
        : applyEdits(text, modify(text, [key], undefined, {}))
    serialized =
      serialized.slice(0, parent.offset) + edited + serialized.slice(parent.offset + parent.length)
  }

  for (const [eventName, definitions] of Object.entries(getBundle(config))) {
    if (!Array.isArray(definitions)) {
      continue
    }
    const event = ANTIGRAVITY_EVENTS.find((candidate) => candidate.eventName === eventName)
    // Remove from the end so array indexes keep referring to the original entries.
    for (let index = definitions.length - 1; index >= 0; index--) {
      const definition = definitions[index] as HookDefinition
      if (!hookDefinitionHasManagedCommand(definition, isManaged)) {
        continue
      }
      managedHooksPresent = true
      const path = [ANTIGRAVITY_HOOK_BUNDLE_NAME, eventName, index]
      if (!event && removeManagedCommands([definition], isManaged).length === 0) {
        edit(path, undefined)
        continue
      }
      const command = event ? commandForEvent(event) : undefined
      for (const key of ['command', 'bash', 'powershell'] as const) {
        if (isManaged(definition[key]) && definition[key] !== command) {
          edit([...path, key], command)
        }
      }
      if (!Array.isArray(definition.hooks)) {
        continue
      }
      for (let hookIndex = definition.hooks.length - 1; hookIndex >= 0; hookIndex--) {
        const hook = definition.hooks[hookIndex]
        if (
          !isPlainObject(hook) ||
          !hookDefinitionHasManagedCommand({ hooks: [hook] }, isManaged)
        ) {
          continue
        }
        const hookPath = [...path, 'hooks', hookIndex]
        if (!event) {
          edit(hookPath, undefined)
        } else {
          if (hook.command !== command) {
            edit([...hookPath, 'command'], command)
          }
          // Legacy exec-form arguments are already included in the replacement command.
          if (hook.args !== undefined) {
            edit([...hookPath, 'args'], undefined)
          }
        }
      }
    }
  }
  return { serialized, managedHooksPresent }
}
