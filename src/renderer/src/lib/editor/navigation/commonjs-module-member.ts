import type { Node } from '@vscode/tree-sitter-wasm'
import { findNameBindings } from './lexical-name-scope'
import { nodeToSite, withParsedTree, type SymbolDefinitionSite } from './tree-sitter-runtime'

type ExportEntry = { key: Node; value: Node }

function staticKey(key: Node | null): Node | null {
  if (key?.type === 'string') {
    return key.namedChildCount === 1 && key.firstNamedChild?.type === 'string_fragment'
      ? key.firstNamedChild
      : null
  }
  return key?.type === 'computed_property_name' ? null : key
}

function memberKey(node: Node): Node | null {
  const index = node.childForFieldName('index')
  return index
    ? index.type === 'string'
      ? staticKey(index)
      : null
    : node.childForFieldName('property')
}

function isModuleExports(node: Node): boolean {
  const object = node.childForFieldName('object')
  return (
    object?.type === 'identifier' && object.text === 'module' && memberKey(node)?.text === 'exports'
  )
}

function objectEntry(object: Node, name: string): ExportEntry | null {
  if (object.type !== 'object') {
    return null
  }
  for (const field of object.namedChildren.toReversed()) {
    if (!field || field.isExtra) {
      continue
    }
    const key =
      field.type === 'shorthand_property_identifier'
        ? field
        : staticKey(field.childForFieldName('key') ?? field.childForFieldName('name'))
    if (!key) {
      return null
    }
    if (key.text === name) {
      return { key, value: field.childForFieldName('value') ?? field }
    }
  }
  return null
}

function publicEntry(root: Node, name: string): ExportEntry | null {
  let linked = true
  let entry: ExportEntry | null = null
  for (const assignment of root.descendantsOfType('assignment_expression')) {
    const left = assignment?.childForFieldName('left')
    const right = assignment?.childForFieldName('right')
    if (!assignment || !left || !right) {
      continue
    }
    const object = left.childForFieldName('object')
    const receiver = object?.type === 'identifier' ? object.text : null
    const onExports = (linked && receiver === 'exports') || (object && isModuleExports(object))
    const key = memberKey(left)
    if (
      (!key && (onExports || receiver === 'module')) ||
      (left.type === 'identifier' && left.text === 'module')
    ) {
      return null
    }
    const isMember = onExports && key?.text === name
    const replaces = receiver === 'module' && key?.text === 'exports'
    const detaches = left.type === 'identifier' && left.text === 'exports'
    if (!isMember && !replaces && !detaches) {
      continue
    }
    // A conditional or nested write cannot be ordered with the module's top-level assignments.
    if (
      assignment.parent?.type !== 'expression_statement' ||
      assignment.parent.parent?.id !== root.id
    ) {
      return null
    }
    if (replaces || detaches) {
      // Replacing either side breaks the initial alias. Only module.exports is returned by require.
      linked = false
      if (replaces) {
        entry = objectEntry(right, name)
      }
    } else if (key) {
      entry = { key, value: right }
    }
  }
  return entry
}

export function findCommonJsExport(
  sourceText: string,
  name: string
): Promise<SymbolDefinitionSite | null> {
  if (!sourceText.includes('exports') || !sourceText.includes(name)) {
    return Promise.resolve(null)
  }
  return withParsedTree(
    'javascript',
    sourceText,
    ({ rootNode }) => {
      const entry = !rootNode.hasError && publicEntry(rootNode, name)
      if (!entry) {
        return null
      }
      const { key, value } = entry
      if (value.type !== 'identifier' && value.type !== 'shorthand_property_identifier') {
        return nodeToSite(key)
      }
      const bindings = findNameBindings(sourceText, value.text, value)
      return bindings.length === 1 && bindings[0].scope.id === rootNode.id
        ? nodeToSite(bindings[0].node)
        : null
    },
    null
  )
}
