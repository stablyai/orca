import { getNodeValue, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  hookDefinitionHasManagedCommand,
  type ManagedCommandPredicate
} from '../agent-hooks/installation/commands/managed-hook-command-matching'
import { findActiveJsonNode } from '../mcp-servers/agent-configs/json-property-removal'
import { ANTIGRAVITY_HOOK_BUNDLE_NAME } from './hook-events'

// Matches agy's own 30 s default; Windows AV/EDR and PowerShell startup under load routinely pass 10 s (#55439).
export const WINDOWS_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS = 30
// agy's hooks.json schema rejects timeout values above signed 32-bit int max.
export const MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS = 2_147_483_647

export function getAntigravityDefaultTimeoutSeconds(
  platform: NodeJS.Platform = process.platform
): number {
  return platform === 'win32'
    ? WINDOWS_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
    : MANAGED_HOOK_TIMEOUT_SECONDS
}

export function isValidAntigravityHookTimeoutSeconds(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ANTIGRAVITY_HOOK_TIMEOUT_SECONDS
  )
}

export function resolveAntigravityManagedTimeoutSeconds(
  existing: unknown,
  defaultTimeoutSeconds: number
): number {
  if (!isValidAntigravityHookTimeoutSeconds(existing)) {
    return defaultTimeoutSeconds
  }
  if (
    defaultTimeoutSeconds > MANAGED_HOOK_TIMEOUT_SECONDS &&
    existing === MANAGED_HOOK_TIMEOUT_SECONDS
  ) {
    return defaultTimeoutSeconds
  }
  return existing
}

/** Matches Go encoding/json field resolution: exact lowercase key wins, otherwise last case-insensitive key. */
export function readCaseInsensitiveProperty(
  record: Record<string, unknown>,
  targetLowerKey: string
): unknown {
  if (Object.hasOwn(record, targetLowerKey)) {
    return record[targetLowerKey]
  }
  let matched: unknown
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === targetLowerKey) {
      matched = value
    }
  }
  return matched
}

export type ActiveCaseInsensitiveField = { key: string; value: unknown }

export type RawEntryActiveFields = {
  command?: ActiveCaseInsensitiveField
  timeout?: ActiveCaseInsensitiveField
  hooks: Map<number, { command?: ActiveCaseInsensitiveField; timeout?: ActiveCaseInsensitiveField }>
}

export type RawBundleFieldIndex = Map<string, Map<number, RawEntryActiveFields>>

function resolveActiveObjectField(
  objectNode: Node,
  lowerName: string
): ActiveCaseInsensitiveField | undefined {
  let lastExact: ActiveCaseInsensitiveField | undefined
  let lastAny: ActiveCaseInsensitiveField | undefined
  for (const prop of objectNode.children ?? []) {
    const keyNode = prop.children?.[0]
    const valNode = prop.children?.[1]
    if (!keyNode || !valNode || typeof keyNode.value !== 'string') {
      continue
    }
    if (keyNode.value.toLowerCase() !== lowerName) {
      continue
    }
    const field: ActiveCaseInsensitiveField = { key: keyNode.value, value: getNodeValue(valNode) }
    lastAny = field
    if (keyNode.value === lowerName) {
      lastExact = field
    }
  }
  return lastExact ?? lastAny
}

/** Resolves repeated mixed-case keys in raw token order, matching Go encoding/json before JSON.parse reorders them. */
export function indexRawAntigravityBundleFields(
  raw: string | null | undefined
): RawBundleFieldIndex | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  const errors: ParseError[] = []
  const tree = parseTree(content, errors, { disallowComments: true, allowTrailingComma: false })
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
      const hooks = new Map<
        number,
        { command?: ActiveCaseInsensitiveField; timeout?: ActiveCaseInsensitiveField }
      >()
      const hooksNode = findActiveJsonNode(defNode, ['hooks'])
      if (hooksNode?.type === 'array') {
        for (let hookIndex = 0; hookIndex < (hooksNode.children?.length ?? 0); hookIndex++) {
          const hookNode = hooksNode.children![hookIndex]
          if (hookNode.type !== 'object') {
            continue
          }
          hooks.set(hookIndex, {
            command: resolveActiveObjectField(hookNode, 'command'),
            timeout: resolveActiveObjectField(hookNode, 'timeout')
          })
        }
      }
      entries.set(defIndex, {
        command: resolveActiveObjectField(defNode, 'command'),
        timeout: resolveActiveObjectField(defNode, 'timeout'),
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
  if (Object.hasOwn(record, lowerName)) {
    return { key: lowerName, value: record[lowerName] }
  }
  const value = readCaseInsensitiveProperty(record, lowerName)
  return value === undefined ? undefined : { key: '', value }
}

/** Restores the raw winning key to the last matching slot so JSON.stringify keeps Go encoding/json semantics. */
export function preserveActiveCaseInsensitiveKeyOrder(
  record: Record<string, unknown>,
  activeField: ActiveCaseInsensitiveField | undefined,
  lowerName: string
): Record<string, unknown> {
  if (!activeField || !activeField.key || activeField.key === lowerName) {
    return record
  }
  const keys = Object.keys(record)
  const lastMatchingKey = keys.findLast((key) => key.toLowerCase() === lowerName)
  if (lastMatchingKey === activeField.key || !Object.hasOwn(record, activeField.key)) {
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

export function isManagedNestedHook(
  hook: Record<string, unknown>,
  commandField: ActiveCaseInsensitiveField | undefined,
  isManagedCommand: ManagedCommandPredicate
): commandField is ActiveCaseInsensitiveField & { value: string } {
  if (!commandField || typeof commandField.value !== 'string') {
    return false
  }
  const args = hook.args
  if (args !== undefined && (!Array.isArray(args) || !args.every((a) => typeof a === 'string'))) {
    return false
  }
  return hookDefinitionHasManagedCommand(
    {
      hooks: [{ ...hook, type: 'command', command: commandField.value, ...(args ? { args } : {}) }]
    },
    isManagedCommand
  )
}

export function resolveManagedHookTimeout(
  definitions: readonly unknown[],
  rawEvent: Map<number, RawEntryActiveFields> | undefined,
  isManagedCommand: ManagedCommandPredicate,
  defaultTimeoutSeconds: number
): number {
  const validTimeouts: number[] = []
  for (let defIndex = 0; defIndex < definitions.length; defIndex++) {
    const definition = definitions[defIndex]
    if (!isPlainObject(definition)) {
      continue
    }
    const rawEntry = rawEvent?.get(defIndex)
    const direct = activeEntryField(definition, rawEntry?.command, 'command')
    const directManaged =
      (direct !== undefined &&
        typeof direct.value === 'string' &&
        isManagedCommand(direct.value)) ||
      (typeof definition.bash === 'string' && isManagedCommand(definition.bash)) ||
      (typeof definition.powershell === 'string' && isManagedCommand(definition.powershell))
    const directTimeout = activeEntryField(definition, rawEntry?.timeout, 'timeout')?.value
    if (directManaged && isValidAntigravityHookTimeoutSeconds(directTimeout)) {
      validTimeouts.push(directTimeout)
    }
    if (!Array.isArray(definition.hooks)) {
      continue
    }
    for (let hookIndex = 0; hookIndex < definition.hooks.length; hookIndex++) {
      const hook = definition.hooks[hookIndex]
      if (!isPlainObject(hook)) {
        continue
      }
      const rawHook = rawEntry?.hooks.get(hookIndex)
      const nestedCommand = activeEntryField(hook, rawHook?.command, 'command')
      const nestedTimeout = activeEntryField(hook, rawHook?.timeout, 'timeout')?.value
      if (
        isManagedNestedHook(hook, nestedCommand, isManagedCommand) &&
        isValidAntigravityHookTimeoutSeconds(nestedTimeout)
      ) {
        validTimeouts.push(nestedTimeout)
      }
    }
  }
  const nonLegacy =
    defaultTimeoutSeconds > MANAGED_HOOK_TIMEOUT_SECONDS
      ? validTimeouts.filter((value) => value !== MANAGED_HOOK_TIMEOUT_SECONDS)
      : validTimeouts
  const custom = nonLegacy.filter((value) => value !== defaultTimeoutSeconds)
  return custom.length > 0 ? Math.max(...custom) : defaultTimeoutSeconds
}
