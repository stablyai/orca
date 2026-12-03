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

function removeArgumentProperties(node: Node, edits: Edit[]): void {
  const properties = node.children ?? []
  for (let index = 0; index < properties.length; index++) {
    if (properties[index].children?.[0]?.value !== 'args') {
      continue
    }
    const first = index
    while (properties[index + 1]?.children?.[0]?.value === 'args') {
      index++
    }
    const previous = properties[first - 1]
    const next = properties[index + 1]
    const start = next || !previous ? properties[first].offset : previous.offset + previous.length
    const end = next?.offset ?? properties[index].offset + properties[index].length
    edits.push({ offset: start, length: end - start, content: '' })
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
  const reconcileTimeout = (node: Node): void => {
    if (defaultTimeoutSeconds === undefined) {
      return
    }
    const timeoutNode = findActiveJsonNode(node, ['timeout'])
    if (!timeoutNode) {
      edits.push({
        offset: node.offset + node.length - 1,
        length: 0,
        content: `,"timeout":${defaultTimeoutSeconds}`
      })
      return
    }
    const desired = resolveAntigravityManagedTimeoutSeconds(
      timeoutNode.value,
      defaultTimeoutSeconds
    )
    if (timeoutNode.value !== desired) {
      edits.push({
        offset: timeoutNode.offset,
        length: timeoutNode.length,
        content: String(desired)
      })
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
        reconcileTimeout(node)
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
        removeArgumentProperties(hookNode, edits)
        reconcileTimeout(hookNode)
      }
    }
  }
  if (edits.length === 0) {
    return raw
  }
  return bom + applyOrderedEdits(content, edits)
}
