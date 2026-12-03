import { getNodeValue, parseTree, type Edit, type Node, type ParseError } from 'jsonc-parser'
import { hookDefinitionHasManagedCommand } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../agent-hooks/installation/configuration/hook-config-schema'
import { findActiveJsonNode } from '../mcp-servers/agent-configs/json-property-removal'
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

function isTimeoutProperty(property: Node): boolean {
  const key = property.children?.[0]?.value
  return typeof key === 'string' && key.toLowerCase() === 'timeout'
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

function selectActiveTimeoutProperty(timeoutProperties: readonly Node[]): Node | undefined {
  let lastExact: Node | undefined
  let lastAny: Node | undefined
  for (const property of timeoutProperties) {
    lastAny = property
    if (property.children?.[0]?.value === 'timeout') {
      lastExact = property
    }
  }
  return lastExact ?? lastAny
}

function reconcileEntryProperties(
  node: Node,
  content: string,
  edits: Edit[],
  options: { removeArgs: boolean; defaultTimeoutSeconds?: number }
): void {
  const timeoutProperties = (node.children ?? []).filter(isTimeoutProperty)
  const keptTimeout =
    options.defaultTimeoutSeconds !== undefined
      ? selectActiveTimeoutProperty(timeoutProperties)
      : undefined
  removeProperties(
    node,
    (property) =>
      (options.removeArgs && property.children?.[0]?.value === 'args') ||
      (keptTimeout !== undefined && isTimeoutProperty(property) && property !== keptTimeout),
    edits
  )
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
  commandForEvent: (event: AntigravityEvent) => string | undefined,
  defaultTimeoutSeconds?: number
): string {
  const bom = raw.charCodeAt(0) === 0xfeff ? '\ufeff' : ''
  const content = bom ? raw.slice(1) : raw
  const errors: ParseError[] = []
  const tree = parseTree(content, errors, { disallowComments: true, allowTrailingComma: false })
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
    const command = commandForEvent(event)
    if (command === undefined) {
      continue
    }
    for (const node of definitions.children ?? []) {
      const definition: HookDefinition = getNodeValue(node)
      if (!hookDefinitionHasManagedCommand(definition, isManaged)) {
        continue
      }
      let directManaged = false
      for (const key of ['command', 'bash', 'powershell'] as const) {
        if (isManaged(definition[key])) {
          directManaged = true
          replace(findActiveJsonNode(node, [key]), command)
        }
      }
      if (directManaged) {
        reconcileEntryProperties(node, content, edits, {
          removeArgs: false,
          defaultTimeoutSeconds
        })
      }
      const hooks = findActiveJsonNode(node, ['hooks'])
      if (hooks?.type !== 'array') {
        continue
      }
      for (const hookNode of hooks.children ?? []) {
        const hook: HookDefinition = { hooks: [getNodeValue(hookNode)] }
        if (!hookDefinitionHasManagedCommand(hook, isManaged)) {
          continue
        }
        replace(findActiveJsonNode(hookNode, ['command']), command)
        reconcileEntryProperties(hookNode, content, edits, {
          removeArgs: true,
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
