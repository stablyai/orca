import type { Node, Tree } from '@vscode/tree-sitter-wasm'

/** Nodes between a bound name and the statement or parameter list that binds it. */
const PATTERN_TYPE =
  /^(?:\w+_pattern|pattern_list|as_pattern_target|tuple|dotted_name|(?:required|optional|default|typed|typed_default)_parameter)$/
const PATTERN_DEFAULT_FIELDS: Readonly<Record<string, string>> = {
  assignment_pattern: 'right',
  object_assignment_pattern: 'right',
  required_parameter: 'value',
  optional_parameter: 'value',
  default_parameter: 'value',
  typed_default_parameter: 'value'
}
/** Parts of a function or class that belong to the scope around it. */
const OUTER_FIELDS: Readonly<Record<string, readonly string[]>> = {
  function_declaration: ['name'],
  generator_function_declaration: ['name'],
  function_signature: ['name'],
  function_definition: ['name', 'return_type'],
  class_definition: ['name', 'superclasses'],
  default_parameter: ['value'],
  typed_default_parameter: ['value', 'type'],
  typed_parameter: ['type'],
  for_in_clause: ['right']
}
const OUTER_FIELD_OWNER =
  /^(?:function_declaration|generator_function_declaration|function_signature|function_definition|class_definition|lambda)$/
const COMPREHENSION_TYPE = /^(?:\w+_comprehension|generator_expression)$/
const BINDING_PARENT_TYPE =
  /^(?:formal_parameters|parameters|lambda_parameters|case_clause|with_item)$/
const BINDING_FIELDS: Readonly<Record<string, string>> = {
  variable_declarator: 'name',
  function_declaration: 'name',
  generator_function_declaration: 'name',
  function_expression: 'name',
  generator_function: 'name',
  class: 'name',
  class_declaration: 'name',
  abstract_class_declaration: 'name',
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
  /^(?:program|module|statement_block|class_static_block|switch_body|function_\w+|generator_function\w*|arrow_function|method_definition|\w+_signature|constructor_type|catch_clause|for_in_statement|lambda|\w+_comprehension|generator_expression|class|class_definition)$/
const BLOCK_SCOPE_TYPE = /^(?:statement_block|switch_body|catch_clause|for_in_statement)$/
const NAMED_EXPRESSION_TYPE = /^(?:function_expression|generator_function|class)$/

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

type NameBinding = { node: Node; scope: Node }

/** TypeScript, JavaScript and Python nodes that bind `name` where `user` stands; imports are left out. */
export function findNameBindings(sourceText: string, name: string, user: Node): NameBinding[] {
  const { rootNode } = user.tree
  const bindings: NameBinding[] = []
  // An assignment after `global name` sets the module's; after `nonlocal name` an outer function's, found by itself.
  const declaredScopes = new Map<number, Node | null>()
  let globalReader: Node | null = null
  for (const node of matchingNames(sourceText, name, user.tree)) {
    const declaration = /^(global|nonlocal)_statement$/.exec(node.parent?.type ?? '')?.[1]
    const binder = declaration ? null : findBinder(node)
    const scope = declaration ? findScope(node) : binder && findBindingScope(binder)
    // The index checks are cheap; `isInScope` climbs the tree for every use of the name.
    if (
      !scope ||
      scope.startIndex > user.startIndex ||
      scope.endIndex < user.endIndex ||
      isInBodyAfter(scope, node, user) ||
      !isInScope(scope, user)
    ) {
      continue
    }
    if (!declaration) {
      bindings.push({ node, scope })
      continue
    }
    declaredScopes.set(scope.id, declaration === 'global' ? rootNode : null)
    if (declaration === 'global' && scope.startIndex > (globalReader ?? rootNode).startIndex) {
      globalReader = scope
    }
  }
  return bindings.flatMap(({ node, scope }) => {
    const declaredScope = declaredScopes.has(scope.id) ? declaredScopes.get(scope.id) : scope
    // Where `user` reads the module's name, the functions around that `global` do not bind it.
    const isSkipped =
      globalReader &&
      declaredScope?.id !== rootNode.id &&
      scope.startIndex <= globalReader.startIndex
    return declaredScope && !isSkipped ? [{ node, scope: declaredScope }] : []
  })
}

/** In `function run(first = opts) { var opts }`, the default cannot read the body's `opts`. */
function isInBodyAfter(scope: Node, node: Node, user: Node): boolean {
  const body = scope.childForFieldName('body')
  return body !== null && node.startIndex >= body.startIndex && user.endIndex <= body.startIndex
}

/** The bindings in the nearest scope around `user`, which hide those further out. */
export function pickInnermostBindings(bindings: NameBinding[], user: Node): NameBinding[] {
  for (let node: Node | null = user; node; node = node.parent) {
    const { id } = node
    const inScope = bindings.filter(({ scope }) => scope.id === id)
    if (inScope.length > 0) {
      return inScope
    }
  }
  return []
}

/** Whether `name` declares a variable, function or class, which only its own scope can see. */
export function isScopedName(name: Node): boolean {
  return findBinder(name) !== null
}

/** Whether `user` can mean a name further out than its innermost `bindings`, or one they leave out. Another block of the
 * same namespace can export the name. A Python class body reads the outer one until it binds its own:
 * `@cached` above `def cached(self)`. */
export function mayMeanOther(sourceText: string, bindings: NameBinding[], user: Node): boolean {
  const { scope } = bindings[0]
  // A namespace with only types hides no variable.
  if (bindings.some(({ node }) => node.parent?.type === 'internal_module')) {
    return true
  }
  if (mayBeRebound(sourceText, scope, user)) {
    return true
  }
  if (scope.type === 'class_definition') {
    return !bindings.some(({ node }) => {
      let statement = node
      while (statement.parent && statement.parent.type !== 'block') {
        statement = statement.parent
      }
      // One inside an `if` may not have run.
      const hasRun =
        statement.parent?.parent?.id === scope.id && statement.endIndex <= user.startIndex
      return node.id === user.id || hasRun
    })
  }
  for (let node: Node | null = user; node; node = node.parent) {
    if (/^(?:internal_)?module$/.test(node.parent?.type ?? '') && node.type === 'statement_block') {
      return true
    }
    if (node.id === scope.id) {
      return false
    }
  }
  return false
}

/** `nonlocal out` lets an inner `def out()` replace the outer one, and after `del out` a class body reads the outer one. */
function mayBeRebound(sourceText: string, scope: Node, user: Node): boolean {
  if (!/\b(?:nonlocal|del)\b/.test(sourceText)) {
    return false
  }
  for (const node of matchingNames(sourceText, user.text, user.tree)) {
    const isRebound =
      node.parent?.type === 'nonlocal_statement'
        ? isInScope(scope, node)
        : scope.type === 'class_definition' &&
          node.startIndex < user.startIndex &&
          assignmentTarget(node).parent?.type === 'delete_statement' &&
          findScope(node)?.id === scope.id
    if (isRebound) {
      return true
    }
  }
  return false
}

/** Without `'use strict'`, a JavaScript function declared in a block can replace the one around it after the block ran. */
export function mayOutliveBlock(name: Node, visibleScope: Node, user: Node): boolean {
  if (name.parent?.type !== 'function_declaration' || !isInScope(visibleScope, name)) {
    return false
  }
  let scope = findScope(name.parent)
  while (scope && BLOCK_SCOPE_TYPE.test(scope.type)) {
    scope = findScope(scope)
  }
  return scope !== null && isInScope(scope, user)
}

function* matchingNames(sourceText: string, name: string, { rootNode }: Tree): Generator<Node> {
  for (let at = sourceText.indexOf(name); at !== -1; at = sourceText.indexOf(name, at + 1)) {
    // Most hits for a short name are inside other words, and a tree lookup is far slower than this check.
    if (/[\w$]/.test(sourceText.charAt(at - 1) + sourceText.charAt(at + name.length))) {
      continue
    }
    const node = rootNode.descendantForIndex(at)
    if (node?.startIndex === at && node.text === name) {
      yield node
    }
  }
}

/** Index local declarations once, so unrelated parameters do not turn each CommonJS write into a full scan. */
export function unboundJsNames(sourceText: string, name: string, tree: Tree): Node[] {
  const scopes = new Map<number, Node>()
  const uses: Node[] = []
  for (const node of matchingNames(sourceText, name, tree)) {
    if (node.type !== 'identifier' && node.type !== 'shorthand_property_identifier_pattern') {
      continue
    }
    const binder = findBinder(node)
    const scope = binder && findBindingScope(binder)
    if (!scope) {
      uses.push(node)
    } else if (!scopes.has(scope.id)) {
      scopes.set(scope.id, node)
    }
  }
  return uses.filter((use) => {
    for (let scope = use.parent; scope; scope = scope.parent) {
      const declaration = scopes.get(scope.id)
      if (declaration && !isInBodyAfter(scope, declaration, use)) {
        return false
      }
    }
    return true
  })
}

export function isCommonJsRequire(sourceText: string, callee: Node): boolean {
  const names = unboundJsNames(sourceText, 'require', callee.tree)
  if (!names.some((node) => node.id === callee.id)) {
    return false
  }
  const topLevel = findScope(callee)?.type === 'program'
  return !names.some((node) => {
    let target = node
    while (target.parent && /^(?:\w+_pattern|parenthesized_expression)$/.test(target.parent.type)) {
      const field = PATTERN_DEFAULT_FIELDS[target.parent.type]
      if (field && target.parent.childForFieldName(field)?.id === target.id) {
        return false
      }
      target = target.parent
    }
    const parent = target.parent
    return (
      parent &&
      /^(?:assignment_expression|augmented_assignment_expression|for_in_statement)$/.test(
        parent.type
      ) &&
      parent.childForFieldName('left')?.id === target.id &&
      !(topLevel && parent.startIndex > callee.startIndex && findScope(parent)?.type === 'program')
    )
  })
}

/** The whole target that holds a name, as in `del (a, b)`. */
function assignmentTarget(name: Node): Node {
  let target = name
  while (
    target.parent &&
    /^(?:expression_list|tuple|list|parenthesized_expression)$/.test(target.parent.type)
  ) {
    target = target.parent
  }
  return target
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
    const target = assignmentTarget(node)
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
  let scope = declaration.parent
  while (scope && !SCOPE_TYPE.test(scope.type)) {
    scope = scope.parent
  }
  // Python assignment expressions bind outside every enclosing comprehension (PEP 572).
  if (declaration.type === 'named_expression') {
    while (scope && /^(?:\w+_comprehension|generator_expression)$/.test(scope.type)) {
      scope = findScope(scope)
    }
  }
  return scope
}

/** A `var` ignores the blocks around it; `for (let …)` keeps its names inside the loop. */
function findBindingScope(binder: Node): Node | null {
  const { parent } = binder
  if (parent?.type === 'lexical_declaration' && parent.parent?.type === 'for_statement') {
    return parent.parent
  }
  const isVar =
    parent?.type === 'variable_declaration' || parent?.childForFieldName('kind')?.text === 'var'
  let scope = findScope(binder)
  while (isVar && scope && BLOCK_SCOPE_TYPE.test(scope.type)) {
    scope = findScope(scope)
  }
  return scope
}

/** Whether `user` can name what `scope` holds. A Python class body hides its names from the functions, classes and
 * comprehensions inside it. A function's own name, a Python default as in `def run(limit=limit)`, and what the first `for`
 * of a comprehension loops over are read outside it. */
export function isInScope(scope: Node, user: Node): boolean {
  let isHidden = false
  let isReadOutside = false
  let node = user
  while (node.id !== scope.id) {
    const { parent } = node
    if (!parent) {
      return false
    }
    if (
      OUTER_FIELDS[parent.type]?.some((field) => parent.childForFieldName(field)?.id === node.id)
    ) {
      isReadOutside = true
    }
    const isComprehension = COMPREHENSION_TYPE.test(parent.type)
    if (isComprehension) {
      const firstClause = parent.namedChildren.find((child) => child?.type === 'for_in_clause')
      isReadOutside &&= firstClause?.id === node.id
      isHidden ||= !isReadOutside && parent.id !== scope.id
    }
    if (isReadOutside && (isComprehension || OUTER_FIELD_OWNER.test(parent.type))) {
      if (parent.id === scope.id) {
        return false
      }
      isReadOutside = false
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
    const defaultField = PATTERN_DEFAULT_FIELDS[parent.type]
    if (
      (defaultField && parent.childForFieldName(defaultField)?.id === node.id) ||
      isReadInPythonPattern(node, parent)
    ) {
      return null
    }
    node = parent
    parent = node.parent
  }
  if (!parent) {
    return null
  }
  if (parent.type === 'except_clause') {
    // In `except Error as exc` only exc is a binding.
    return name.parent?.type === 'as_pattern_target' ? node : null
  }
  if (BINDING_PARENT_TYPE.test(parent.type)) {
    // `with lock:` only reads the name; `as` binds one.
    return parent.type === 'with_item' && node.type !== 'as_pattern' ? null : node
  }
  const field = BINDING_FIELDS[parent.type]
  if (!field || parent.childForFieldName(field)?.id !== node.id) {
    return null
  }
  // `for (item of items)` without `const`, `let` or `var` assigns a variable declared elsewhere.
  if (parent.type === 'for_in_statement' && !parent.childForFieldName('kind')) {
    return null
  }
  // A declaration's name belongs to the scope around it; a parameter, loop variable or named expression to the node itself.
  return field === 'name' && !NAMED_EXPRESSION_TYPE.test(parent.type) ? parent : node
}

/** `Failure` in `except Failure as e`, and `Point`, `x` and `Color` in `case Point(x=0) | Color.RED`. */
function isReadInPythonPattern(node: Node, parent: Node): boolean {
  switch (parent.type) {
    case 'as_pattern':
      return node.type !== 'case_pattern' && parent.firstNamedChild?.id === node.id
    case 'class_pattern':
      return node.type === 'dotted_name'
    case 'keyword_pattern':
      return parent.firstNamedChild?.id === node.id
    case 'dotted_name':
      return parent.namedChildCount > 1
    default:
      return false
  }
}
