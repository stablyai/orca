import { getNodeValue, parseTree, type Edit, type Node, type ParseError } from 'jsonc-parser'
import { hookDefinitionHasManagedCommand } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import { findActiveJsonNode } from '../mcp-servers/agent-configs/json-property-removal'
import { splitByteOrderMark } from '../../shared/text/byte-order-mark'
import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_HOOK_BUNDLE_NAME,
  type AntigravityEvent
} from './hook-events'
import {
  createAntigravityManagedCommandMatcher,
  resolveAntigravityManagedTimeoutSeconds
} from './hooks-json-bundle'

function applyOrderedEdits(content: string, edits: readonly Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.offset - b.offset)
  const parts: string[] = []
  let pos = 0
  for (const edit of sorted) {
    if (edit.offset < pos) {
      throw new Error(`Overlapping JSON edit at offset ${edit.offset}`)
    }
    parts.push(content.slice(pos, edit.offset), edit.content)
    pos = edit.offset + edit.length
  }
  parts.push(content.slice(pos))
  return parts.join('')
}

const CANONICAL_POSITIVE_INT = /^[1-9][0-9]*$/

function isCaseInsensitiveProperty(property: Node, lowerName: string): boolean {
  const key = property.children?.[0]?.value
  return typeof key === 'string' && key.toLowerCase() === lowerName
}

function removeProperties(
  node: Node,
  shouldRemove: (property: Node) => boolean,
  edits: Edit[]
): void {
  const properties = node.children ?? []
  for (let index = 0; index < properties.length; index++) {
    if (!shouldRemove(properties[index])) {
      continue
    }
    const first = index
    while (index + 1 < properties.length && shouldRemove(properties[index + 1])) {
      index++
    }
    const previous = properties[first - 1]
    const next = properties[index + 1]
    const start = next || !previous ? properties[first].offset : previous.offset + previous.length
    const end = next?.offset ?? properties[index].offset + properties[index].length
    edits.push({ offset: start, length: end - start, content: '' })
  }
}

function selectActiveProperty(node: Node, lowerName: string): Node | undefined {
  const skipNull = lowerName === 'command' || lowerName === 'timeout'
  let last: Node | undefined
  for (const property of node.children ?? []) {
    if (!isCaseInsensitiveProperty(property, lowerName)) {
      continue
    }
    if (skipNull && property.children?.[1]?.type === 'null') {
      continue
    }
    last = property
  }
  return last
}

function isManagedEntryNode(
  entryNode: Node,
  rawEntry: Record<string, unknown>,
  isManaged: ReturnType<typeof createAntigravityManagedCommandMatcher>
): { activeProp: Node; matchedCommand: string } | undefined {
  const activeCommandProp = selectActiveProperty(entryNode, 'command')
  const activeCommandVal = activeCommandProp?.children?.[1]?.value
  if (!activeCommandProp || typeof activeCommandVal !== 'string') {
    return undefined
  }
  const activeArgsProp = selectActiveProperty(entryNode, 'args')
  const rawArgs = activeArgsProp?.children?.[1]
    ? getNodeValue(activeArgsProp.children[1])
    : undefined
  const args = rawArgs === null ? undefined : rawArgs
  if (
    args !== undefined &&
    (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string'))
  ) {
    return undefined
  }
  const { args: _ignoredArgs, ...entryRest } = rawEntry
  const candidate: HookDefinition = {
    hooks: [
      {
        ...entryRest,
        type: 'command',
        command: activeCommandVal,
        ...(args !== undefined ? { args } : {})
      }
    ]
  }
  let matchedCommand: string | undefined
  const captureManaged: typeof isManaged = (command) => {
    if (!isManaged(command)) {
      return false
    }
    matchedCommand = command
    return true
  }
  return hookDefinitionHasManagedCommand(candidate, captureManaged)
    ? { activeProp: activeCommandProp, matchedCommand: matchedCommand ?? activeCommandVal }
    : undefined
}

function reconcileEntryProperties(
  node: Node,
  content: string,
  edits: Edit[],
  options: {
    removeArgs: boolean
    managedCommand?: { activeProp: Node; replacement: string }
    defaultTimeoutSeconds?: number
  }
): void {
  const keptTimeout =
    options.defaultTimeoutSeconds !== undefined ? selectActiveProperty(node, 'timeout') : undefined
  const keptCommand = options.managedCommand?.activeProp
  removeProperties(
    node,
    (property) =>
      (options.removeArgs && isCaseInsensitiveProperty(property, 'args')) ||
      (keptCommand !== undefined &&
        isCaseInsensitiveProperty(property, 'command') &&
        property !== keptCommand) ||
      (keptTimeout !== undefined &&
        isCaseInsensitiveProperty(property, 'timeout') &&
        property !== keptTimeout),
    edits
  )
  if (options.managedCommand) {
    const { activeProp, replacement } = options.managedCommand
    const cmdKeyNode = activeProp.children?.[0]
    const cmdValNode = activeProp.children?.[1]
    if (cmdKeyNode && cmdKeyNode.value !== 'command') {
      edits.push({ offset: cmdKeyNode.offset, length: cmdKeyNode.length, content: '"command"' })
    }
    if (cmdValNode && cmdValNode.value !== replacement) {
      edits.push({
        offset: cmdValNode.offset,
        length: cmdValNode.length,
        content: JSON.stringify(replacement)
      })
    }
  }
  if (options.defaultTimeoutSeconds === undefined) {
    return
  }
  if (!keptTimeout) {
    edits.push({
      offset: node.offset + node.length - 1,
      length: 0,
      content: `,"timeout":${options.defaultTimeoutSeconds}`
    })
    return
  }
  const keyNode = keptTimeout.children?.[0]
  const valueNode = keptTimeout.children?.[1]
  if (!keyNode || !valueNode) {
    return
  }
  if (keyNode.value !== 'timeout') {
    edits.push({ offset: keyNode.offset, length: keyNode.length, content: '"timeout"' })
  }
  const desired = resolveAntigravityManagedTimeoutSeconds(
    valueNode.value,
    options.defaultTimeoutSeconds
  )
  const rawValue = content.slice(valueNode.offset, valueNode.offset + valueNode.length)
  if (!CANONICAL_POSITIVE_INT.test(rawValue) || rawValue !== String(desired)) {
    edits.push({ offset: valueNode.offset, length: valueNode.length, content: String(desired) })
  }
}

export function refreshAntigravityHookEntries(
  raw: string,
  commandForEvent: (event: AntigravityEvent, existingCommand: string) => string | undefined,
  defaultTimeoutSeconds?: number,
  parsed?: Node
): string {
  const { bom, text: content } = splitByteOrderMark(raw)
  const errors: ParseError[] = []
  const tree =
    parsed ?? parseTree(content, errors, { disallowComments: true, allowTrailingComma: false })
  if (!tree || tree.type !== 'object' || errors.length > 0) {
    return raw
  }
  const bundle = findActiveJsonNode(tree, [ANTIGRAVITY_HOOK_BUNDLE_NAME])
  const isManaged = createAntigravityManagedCommandMatcher()
  const edits: Edit[] = []
  const replace = (node: Node | undefined, command: string): void => {
    if (node && node.value !== command) {
      edits.push({ offset: node.offset, length: node.length, content: JSON.stringify(command) })
    }
  }
  for (const event of ANTIGRAVITY_EVENTS) {
    const definitions = findActiveJsonNode(bundle, [event.eventName])
    if (definitions?.type !== 'array') {
      continue
    }
    for (const node of definitions.children ?? []) {
      if (node.type !== 'object') {
        continue
      }
      const definition: unknown = getNodeValue(node)
      if (!isPlainObject(definition)) {
        continue
      }
      const managedDirectMatch = isManagedEntryNode(node, definition, isManaged)
      const directReplacement = managedDirectMatch
        ? commandForEvent(event, managedDirectMatch.matchedCommand)
        : undefined
      const managedDirectCommand =
        managedDirectMatch && directReplacement !== undefined
          ? { activeProp: managedDirectMatch.activeProp, replacement: directReplacement }
          : undefined
      let directManaged = managedDirectCommand !== undefined
      for (const key of ['bash', 'powershell'] as const) {
        const keyValue = definition[key]
        if (typeof keyValue === 'string' && isManaged(keyValue)) {
          const altReplacement = commandForEvent(event, keyValue)
          if (altReplacement !== undefined) {
            directManaged = true
            replace(findActiveJsonNode(node, [key]), altReplacement)
          }
        }
      }
      if (directManaged) {
        reconcileEntryProperties(node, content, edits, {
          removeArgs: managedDirectCommand !== undefined,
          managedCommand: managedDirectCommand,
          defaultTimeoutSeconds
        })
      }
      const hooks = selectActiveProperty(node, 'hooks')?.children?.[1]
      if (hooks?.type !== 'array') {
        continue
      }
      for (const hookNode of hooks.children ?? []) {
        if (hookNode.type !== 'object') {
          continue
        }
        const rawHook: unknown = getNodeValue(hookNode)
        if (!isPlainObject(rawHook)) {
          continue
        }
        const managedNestedMatch = isManagedEntryNode(hookNode, rawHook, isManaged)
        if (!managedNestedMatch) {
          continue
        }
        const nestedReplacement = commandForEvent(event, managedNestedMatch.matchedCommand)
        if (nestedReplacement === undefined) {
          continue
        }
        reconcileEntryProperties(hookNode, content, edits, {
          removeArgs: true,
          managedCommand: {
            activeProp: managedNestedMatch.activeProp,
            replacement: nestedReplacement
          },
          defaultTimeoutSeconds
        })
      }
    }
  }
  if (edits.length === 0) {
    return raw
  }
  return bom + applyOrderedEdits(content, edits)
}
