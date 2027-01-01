import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { findNameNodeAtCursor } from './lexical-name-scope'

export function findPhpParameter(
  tree: Tree,
  symbolName: string,
  lineNumber: number,
  column: number
): Node | null {
  if (!symbolName.startsWith('$')) {
    return null
  }
  // Monaco returns one word for `$name`. The PHP grammar splits it into two tokens.
  const token =
    findNameNodeAtCursor(tree, symbolName.slice(1), lineNumber, column) ??
    findNameNodeAtCursor(tree, '$', lineNumber, column)
  const variable = token?.parent
  if (variable?.type !== 'variable_name' || variable.text !== symbolName) {
    return null
  }
  const access = variable.parent
  if (
    access?.type === 'scoped_property_access_expression' &&
    access.childForFieldName('name')?.id === variable.id
  ) {
    return null
  }
  for (let node = variable; node.parent; node = node.parent) {
    const scope = node.parent
    if (scope.type === 'declaration_list' || scope.type === 'global_declaration') {
      return null
    }
    if (
      !/^(function_definition|method_declaration|anonymous_function|arrow_function)$/.test(
        scope.type
      )
    ) {
      continue
    }
    const parameters = scope.childForFieldName('parameters')
    if (node.id !== parameters?.id && node.id !== scope.childForFieldName('body')?.id) {
      // A capture list reads variables from the scope where the closure is created.
      if (node.type === 'anonymous_function_use_clause') {
        continue
      }
      return null
    }
    for (const parameter of parameters?.namedChildren ?? []) {
      const name = parameter?.childForFieldName('name')
      if (name?.text === symbolName) {
        return name
      }
    }
    // Only arrow functions capture surrounding variables implicitly.
    const isCaptured =
      scope.type === 'arrow_function' ||
      scope.namedChildren
        .find((child) => child?.type === 'anonymous_function_use_clause')
        ?.descendantsOfType('variable_name')
        .some((captured) => captured?.text === symbolName)
    if (!isCaptured) {
      return null
    }
  }
  return null
}
