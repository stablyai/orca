import type { Node } from '@vscode/tree-sitter-wasm'
import { findNameBindings, unboundJsNames } from './lexical-name-scope'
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

function* exportWrites(root: Node) {
  for (const node of root.descendantsOfType(['assignment_expression', 'unary_expression'])) {
    if (
      !node ||
      (node.type === 'assignment_expression' &&
        node.parent?.type === 'assignment_expression' &&
        node.parent.childForFieldName('right')?.id === node.id)
    ) {
      continue
    }
    const topLevel =
      node.parent?.type === 'expression_statement' && node.parent.parent?.id === root.id
    if (node.type === 'unary_expression') {
      let left = node.childForFieldName('argument')
      while (left?.type === 'parenthesized_expression') {
        left = left.firstNamedChild
      }
      if (left && node.childForFieldName('operator')?.text === 'delete') {
        yield { left, value: null, topLevel }
      }
      continue
    }
    // A top-level chain writes its final value to each target, from right to left.
    const targets: Node[] = []
    let value: Node | null = node
    while (value?.type === 'assignment_expression') {
      const left = value.childForFieldName('left')
      if (left) {
        targets.push(left)
      }
      value = value.childForFieldName('right')
    }
    for (const left of targets.toReversed()) {
      yield { left, value, topLevel }
    }
  }
}

function publicEntry(root: Node, sourceText: string, name: string): ExportEntry | null {
  if (
    root.namedChildren.some(
      (node) => node?.type === 'export_statement' || node?.type === 'import_statement'
    )
  ) {
    return null
  }
  const freeNames = (key: string) =>
    new Set(unboundJsNames(sourceText, key, root.tree).map((node) => node.id))
  const modules = freeNames('module')
  const exportsNames = freeNames('exports')
  const isPublicObject = (node: Node | null) => {
    const receiver = node?.childForFieldName('object')
    return node && receiver && modules.has(receiver.id) && memberKey(node)?.text === 'exports'
  }
  // Initially linked, and linked again when both sides receive the same value in a chain.
  let publicId: number | undefined
  let aliasId: number | undefined
  let lastRebinding: number | undefined
  let entry: ExportEntry | null = null
  for (const { left, value, topLevel } of exportWrites(root)) {
    const object = left.childForFieldName('object')
    const onModule = object && modules.has(object.id)
    const rebound = value && value.id === lastRebinding
    const onExports =
      (object && exportsNames.has(object.id) && (rebound || publicId === aliasId)) ||
      isPublicObject(object)
    const key = memberKey(left)
    if (modules.has(left.id) || (!key && (onExports || onModule))) {
      return null
    }
    const replaces = onModule && key?.text === 'exports'
    const detaches = exportsNames.has(left.id)
    if (!replaces && !detaches && !(onExports && key?.text === name)) {
      continue
    }
    if (!topLevel || (replaces && !value)) {
      return null
    }
    if (replaces || detaches) {
      lastRebinding = value?.id
    }
    if (replaces) {
      publicId = value?.id
      entry = value && objectEntry(value, name)
    } else if (detaches && value) {
      aliasId = isPublicObject(value) ? publicId : value.id
    } else if (key) {
      // A member to the left of a replacement in the same chain can belong to the old object.
      entry = value && !rebound ? { key, value } : null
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
      const entry = !rootNode.hasError && publicEntry(rootNode, sourceText, name)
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
