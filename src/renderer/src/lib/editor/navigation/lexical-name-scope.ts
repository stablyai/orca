import type { Node, Tree } from '@vscode/tree-sitter-wasm'

/** Nodes between a bound name and the statement or parameter list that binds it. */
const PATTERN_TYPE =
  /^(?:\w+_pattern|pattern_list|tuple|dotted_name|(?:required|optional|default|typed|typed_default)_parameter)$/
const PATTERN_DEFAULT_FIELDS: Readonly<Record<string, string>> = {
  assignment_pattern: 'right',
  object_assignment_pattern: 'right',
  default_parameter: 'value',
  typed_default_parameter: 'value'
}
const BINDING_PARENT_TYPE =
  /^(?:formal_parameters|parameters|lambda_parameters|case_clause|as_pattern_target)$/
const BINDING_FIELDS: Readonly<Record<string, string>> = {
  variable_declarator: 'name',
  function_declaration: 'name',
  generator_function_declaration: 'name',
  function_expression: 'name',
  class_declaration: 'name',
  enum_declaration: 'name',
  internal_module: 'name',
  arrow_function: 'parameter',
  catch_clause: 'parameter',
  for_in_statement: 'left',
  function_definition: 'name',
  class_definition: 'name',
  assignment: 'left',
  named_expression: 'name',
  for_statement: 'left',
  for_in_clause: 'left'
}
const SCOPE_TYPE =
  /^(?:program|module|statement_block|class_static_block|switch_body|function_\w+|generator_function\w*|arrow_function|method_definition|\w+_signature|constructor_type|catch_clause|for_in_statement|lambda|\w+_comprehension|generator_expression|class_definition)$/

/** The identifier at a 1-based cursor, which may sit just after its last character. */
export function findNameNodeAtCursor(
  tree: Tree,
  name: string,
  lineNumber: number,
  column: number
): Node | null {
  return (
    [column - 1, column - 2]
      .filter((index) => index >= 0)
      .map((index) => tree.rootNode.descendantForPosition({ row: lineNumber - 1, column: index }))
      .find((node) => node?.text === name) ?? null
  )
}

/** TypeScript, JavaScript and Python nodes that bind `name` where `user` stands; imports are left out. */
export function findNameBindings(sourceText: string, name: string, user: Node): Node[] {
  const bindings: Node[] = []
  for (const node of matchingNames(sourceText, name, user.tree)) {
    const binder = findBinder(node)
    const scope = binder && findScope(binder)
    if (scope && isInScope(scope, user)) {
      bindings.push(node)
    }
  }
  return bindings
}

function* matchingNames(sourceText: string, name: string, { rootNode }: Tree): Generator<Node> {
  for (let at = sourceText.indexOf(name); at !== -1; at = sourceText.indexOf(name, at + 1)) {
    const node = rootNode.descendantForIndex(at)
    if (node?.startIndex === at && node.text === name) {
      yield node
    }
  }
}

/** A deletion, an update such as `+=` or a possible global write makes a direct package alias ambiguous too. */
export function hasPythonExportConflict(
  sourceText: string,
  name: string,
  statement: Node
): boolean {
  for (const node of matchingNames(sourceText, name, statement.tree)) {
    if (node.parent?.type === 'global_statement') {
      return true
    }
    let target = node
    while (
      target.parent &&
      /^(?:expression_list|tuple|tuple_pattern|list|parenthesized_expression)$/.test(
        target.parent.type
      )
    ) {
      target = target.parent
    }
    const isRewritten =
      target.parent?.type === 'delete_statement' ||
      (target.parent?.type === 'augmented_assignment' &&
        target.parent.childForFieldName('left')?.id === target.id)
    const binder = isRewritten ? target : findBinder(node)
    if (binder && findScope(binder)?.type === 'module') {
      return true
    }
  }
  return false
}

/** Nearest scope that holds the names a node declares. */
export function findScope(declaration: Node): Node | null {
  let node = declaration
  for (let scope = node.parent; scope; scope = scope.parent) {
    if (
      SCOPE_TYPE.test(scope.type) &&
      (declaration.type !== 'named_expression' || holdsPythonAssignment(scope, node))
    ) {
      return scope
    }
    node = scope
  }
  return null
}

// Assignment expressions skip comprehensions (PEP 572). Defaults and class bases run in
// the enclosing scope, while the corresponding bodies hold their own bindings.
function holdsPythonAssignment(scope: Node, child: Node): boolean {
  if (/^(?:function_definition|class_definition|lambda)$/.test(scope.type)) {
    return scope.childForFieldName('body')?.id === child.id
  }
  return !/^(?:\w+_comprehension|generator_expression)$/.test(scope.type)
}

/** Whether `user` can name what `scope` holds. A Python class body hides its names from the functions and classes inside it. */
export function isInScope(scope: Node, user: Node): boolean {
  let isHidden = false
  let node = user
  while (node.id !== scope.id) {
    const { parent } = node
    if (!parent) {
      return false
    }
    isHidden ||=
      /^(?:function_definition|class_definition|lambda)$/.test(parent.type) &&
      parent.id !== scope.id &&
      parent.childForFieldName('body')?.id === node.id
    node = parent
  }
  return !(isHidden && scope.type === 'class_definition')
}

/** The node whose parent chain starts the search for the scope of a bound name; null when `name` is only used. */
function findBinder(name: Node): Node | null {
  if (!/^(?:identifier|type_identifier|shorthand_property_identifier_pattern)$/.test(name.type)) {
    return null
  }
  let node = name
  let { parent } = node
  while (parent && PATTERN_TYPE.test(parent.type)) {
    // A qualified value pattern reads an existing name. Only a bare name captures.
    if (parent.type === 'dotted_name' && parent.namedChildCount > 1) {
      return null
    }
    const defaultField = PATTERN_DEFAULT_FIELDS[parent.type]
    if (defaultField && parent.childForFieldName(defaultField)?.id === node.id) {
      return null
    }
    node = parent
    parent = node.parent
  }
  if (!parent) {
    return null
  }
  if (BINDING_PARENT_TYPE.test(parent.type)) {
    return node
  }
  const field = BINDING_FIELDS[parent.type]
  if (!field || parent.childForFieldName(field)?.id !== node.id) {
    return null
  }
  // A declaration's name belongs to the scope around it; a parameter or loop variable to the node itself.
  return field === 'name' ? parent : node
}
