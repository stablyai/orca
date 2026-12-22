import { getNodeValue, parseTree, type Node, type ParseError } from 'jsonc-parser'
import {
  hookDefinitionHasManagedCommand,
  type ManagedCommandPredicate
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { findActiveJsonNode } from '../mcp-servers/agent-configs/json-property-removal'
import { ANTIGRAVITY_HOOK_BUNDLE_NAME } from './hook-events'

export type ActiveCaseInsensitiveField = { key: string; value: unknown }

export type RawNestedHookActiveFields = {
  command?: ActiveCaseInsensitiveField
  timeout?: ActiveCaseInsensitiveField
  args?: ActiveCaseInsensitiveField
}

export type RawEntryActiveFields = {
  command?: ActiveCaseInsensitiveField
  timeout?: ActiveCaseInsensitiveField
  args?: ActiveCaseInsensitiveField
  hooksField?: ActiveCaseInsensitiveField
  hooks: Map<number, RawNestedHookActiveFields>
}

export type RawBundleFieldIndex = Map<string, Map<number, RawEntryActiveFields>>

// In Go encoding/json, decoding null into a string or int32 is a no-op; into a slice it sets nil.
function ignoresNullValue(lowerName: string): boolean {
  return lowerName === 'command' || lowerName === 'timeout'
}

function resolveActiveObjectProperty(objectNode: Node, lowerName: string): Node | undefined {
  let last: Node | undefined
  for (const prop of objectNode.children ?? []) {
    const keyNode = prop.children?.[0]
    const valNode = prop.children?.[1]
    if (!keyNode || !valNode || typeof keyNode.value !== 'string') {
      continue
    }
    if (keyNode.value.toLowerCase() !== lowerName) {
      continue
    }
    if (ignoresNullValue(lowerName) && valNode.type === 'null') {
      continue
    }
    last = prop
  }
  return last
}

function resolveActiveObjectField(
  objectNode: Node,
  lowerName: string
): ActiveCaseInsensitiveField | undefined {
  const prop = resolveActiveObjectProperty(objectNode, lowerName)
  const keyNode = prop?.children?.[0]
  const valNode = prop?.children?.[1]
  if (!keyNode || !valNode || typeof keyNode.value !== 'string') {
    return undefined
  }
  return { key: keyNode.value, value: getNodeValue(valNode) }
}

/** Resolves repeated mixed-case keys in raw token order, matching Go encoding/json before JSON.parse reorders them. */
export function indexRawAntigravityBundleFields(
  raw: string | null | undefined,
  parsed?: Node
): RawBundleFieldIndex | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const errors: ParseError[] = []
  const tree =
    parsed ?? parseTree(content, errors, { disallowComments: true, allowTrailingComma: false })
  if (!tree || tree.type !== 'object' || errors.length > 0) {
    return undefined
  }
  const bundle = findActiveJsonNode(tree, [ANTIGRAVITY_HOOK_BUNDLE_NAME])
  if (!bundle || bundle.type !== 'object') {
    return undefined
  }
  const byEvent: RawBundleFieldIndex = new Map()
  const activeEventNodes = new Map<string, Node>()
  for (const prop of bundle.children ?? []) {
    const key = prop.children?.[0]?.value
    const val = prop.children?.[1]
    if (typeof key === 'string' && val) {
      activeEventNodes.set(key, val)
    }
  }
  for (const [eventName, eventNode] of activeEventNodes) {
    if (eventNode.type !== 'array') {
      continue
    }
    const entries = new Map<number, RawEntryActiveFields>()
    for (let defIndex = 0; defIndex < (eventNode.children?.length ?? 0); defIndex++) {
      const defNode = eventNode.children![defIndex]
      if (defNode.type !== 'object') {
        continue
      }
      const hooks = new Map<number, RawNestedHookActiveFields>()
      const hooksProp = resolveActiveObjectProperty(defNode, 'hooks')
      const hooksKeyNode = hooksProp?.children?.[0]
      const hooksNode = hooksProp?.children?.[1]
      const hooksField =
        hooksKeyNode && hooksNode && typeof hooksKeyNode.value === 'string'
          ? { key: hooksKeyNode.value, value: getNodeValue(hooksNode) }
          : undefined
      if (hooksNode?.type === 'array') {
        for (let hookIndex = 0; hookIndex < (hooksNode.children?.length ?? 0); hookIndex++) {
          const hookNode = hooksNode.children![hookIndex]
          if (hookNode.type !== 'object') {
            continue
          }
          hooks.set(hookIndex, {
            command: resolveActiveObjectField(hookNode, 'command'),
            timeout: resolveActiveObjectField(hookNode, 'timeout'),
            args: resolveActiveObjectField(hookNode, 'args')
          })
        }
      }
      entries.set(defIndex, {
        command: resolveActiveObjectField(defNode, 'command'),
        timeout: resolveActiveObjectField(defNode, 'timeout'),
        args: resolveActiveObjectField(defNode, 'args'),
        hooksField,
        hooks
      })
    }
    byEvent.set(eventName, entries)
  }
  return byEvent
}

export function activeEntryField(
  record: Record<string, unknown>,
  rawField: ActiveCaseInsensitiveField | undefined,
  lowerName: string
): ActiveCaseInsensitiveField | undefined {
  if (rawField) {
    return rawField
  }
  let last: ActiveCaseInsensitiveField | undefined
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() !== lowerName) {
      continue
    }
    if (ignoresNullValue(lowerName) && value === null) {
      continue
    }
    last = { key, value }
  }
  return last
}

export function activeHooksArray(
  definition: Record<string, unknown>,
  rawEntry?: RawEntryActiveFields
): { key: string; hooks: unknown[] } | undefined {
  const field = activeEntryField(definition, rawEntry?.hooksField, 'hooks')
  if (!field || !Array.isArray(field.value)) {
    return undefined
  }
  return { key: field.key, hooks: field.value }
}

/** Restores raw winning keys to their last matching slots so JSON.stringify keeps Go encoding/json semantics. */
export function preserveRecordKeyOrder(
  record: Record<string, unknown>,
  fields: Partial<
    Record<'command' | 'timeout' | 'args' | 'hooks', ActiveCaseInsensitiveField | undefined>
  >
): Record<string, unknown> {
  let current = record
  for (const lowerName of ['command', 'timeout', 'args', 'hooks'] as const) {
    current = preserveActiveCaseInsensitiveKeyOrder(current, fields[lowerName], lowerName)
  }
  return current
}

function preserveActiveCaseInsensitiveKeyOrder(
  record: Record<string, unknown>,
  activeField: ActiveCaseInsensitiveField | undefined,
  lowerName: string
): Record<string, unknown> {
  if (!activeField || !activeField.key || !Object.hasOwn(record, activeField.key)) {
    return record
  }
  const keys = Object.keys(record)
  const lastMatchingKey = keys.findLast(
    (key) =>
      key.toLowerCase() === lowerName && (!ignoresNullValue(lowerName) || record[key] !== null)
  )
  if (lastMatchingKey === activeField.key) {
    return record
  }
  const reordered: Record<string, unknown> = {}
  for (const key of keys) {
    if (key !== activeField.key) {
      reordered[key] = record[key]
    }
  }
  reordered[activeField.key] = record[activeField.key]
  return reordered
}

export function hasNoCustomArgs(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0)
}

export function isManagedCommandEntry(
  entry: Record<string, unknown>,
  commandField: ActiveCaseInsensitiveField | undefined,
  argsField: ActiveCaseInsensitiveField | undefined,
  isManagedCommand: ManagedCommandPredicate
): commandField is ActiveCaseInsensitiveField & { value: string } {
  if (!commandField || typeof commandField.value !== 'string') {
    return false
  }
  const rawArgs = activeEntryField(entry, argsField, 'args')?.value
  const args = rawArgs === null ? undefined : rawArgs
  if (args !== undefined && (!Array.isArray(args) || !args.every((a) => typeof a === 'string'))) {
    return false
  }
  const { args: _ignoredArgs, ...entryRest } = entry
  return hookDefinitionHasManagedCommand(
    {
      hooks: [
        { ...entryRest, type: 'command', command: commandField.value, ...(args ? { args } : {}) }
      ]
    },
    isManagedCommand
  )
}
