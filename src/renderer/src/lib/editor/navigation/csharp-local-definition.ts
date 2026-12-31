import type { Node } from '@vscode/tree-sitter-wasm'

// A type header is outside its declaration_list but cannot see top-level locals either.
const TYPE_DECLARATION = /^(?:class|struct|interface|record|enum|delegate)_declaration$/

/** Resolve a value name at the cursor without advertising locals as definitions to other files. */
export function findCSharpLocalDeclaration(user: Node | null): Node | null {
  if (user?.type === 'implicit_parameter') {
    return user
  }
  if (user?.type !== 'identifier' || !isValueName(user)) {
    return null
  }
  // Each Node.parent lookup starts at the root, so collect the path once for deep expressions.
  const ancestors: Node[] = []
  let current = user.tree.rootNode
  while (current.id !== user.id) {
    const child = current.childWithDescendant(user)
    if (!child) {
      return null
    }
    ancestors.push(current)
    current = child
  }
  const name = user.text
  let nestedFunction: Node | null = null
  let needsConstant = false
  for (const parent of ancestors.toReversed()) {
    if (
      parent.type === 'declaration_list' ||
      parent.type === 'ERROR' ||
      TYPE_DECLARATION.test(parent.type)
    ) {
      break
    }
    if (startsPattern(parent, user)) {
      if (!startsConstantExpression(user)) {
        return null
      }
      needsConstant = true
    }
    const declared = visibleName(parent, current, name)
    if (declared) {
      if (needsConstant && !isLocalConstant(declared)) {
        return null
      }
      // A pattern or out variable in a nested function can hide an otherwise valid capture.
      return nestedFunction && hasShadowingBinding(nestedFunction, user) ? null : declared
    }
    if (PARAMETER_SCOPES.has(parent.type)) {
      nestedFunction = parent
    }
    current = parent
  }
  return null
}

// The grammar puts both `+ 1` and `&& b` inside the pattern. Only the former binds before `is`.
const CONSTANT_OPERATORS = new Set(['+', '-', '*', '/', '%', '<<', '>>', '>>>'])

function startsConstantExpression(user: Node): boolean {
  const expression = user.parent
  return (
    expression?.type === 'binary_expression' &&
    CONSTANT_OPERATORS.has(expression.childForFieldName('operator')?.type ?? '')
  )
}

function isLocalConstant(name: Node): boolean {
  const statement = name.parent?.parent?.parent
  return (
    statement?.type === 'local_declaration_statement' &&
    statement.namedChildren.some((child) => child?.type === 'modifier' && child.text === 'const')
  )
}

function startsPattern(parent: Node, user: Node): boolean {
  const pattern = /^(?:constant_pattern|subpattern)$/.test(parent.type)
    ? parent
    : parent.type === 'is_expression'
      ? parent.childForFieldName('right')
      : null
  return pattern?.startIndex === user.startIndex
}

function isValueName(user: Node): boolean {
  const parent = user.parent
  if (!parent || parent.childForFieldName('type')?.id === user.id) {
    return false
  }
  if (parent.childForFieldName('name')?.id === user.id) {
    return /^(?:parameter|parameter_list|catch_declaration|variable_declarator)$/.test(parent.type)
  }
  switch (parent.type) {
    case 'generic_name':
    case 'qualified_name':
    case 'alias_qualified_name':
    case 'type_argument_list':
    case 'labeled_statement':
    case 'goto_statement':
    case 'attribute':
    case 'constant_pattern':
    case 'subpattern':
      return false
    case 'as_expression':
      return parent.childForFieldName('left')?.id === user.id
    case 'anonymous_object_creation_expression':
    case 'with_initializer':
      return user.nextSibling?.type !== '='
    case 'assignment_expression': {
      // In an initializer or [Rule(limit = value)], the left name is a member.
      const container = parent.parent?.type
      return (
        (container !== 'initializer_expression' && container !== 'attribute_argument') ||
        parent.childForFieldName('left')?.id !== user.id
      )
    }
    default:
      return true
  }
}

const PARAMETER_SCOPES = new Set([
  'method_declaration',
  'constructor_declaration',
  'indexer_declaration',
  'operator_declaration',
  'conversion_operator_declaration',
  'local_function_statement',
  'lambda_expression',
  'anonymous_method_expression'
])

function visibleName(parent: Node, from: Node, name: string): Node | null {
  const isFrom = (field: string) => parent.childForFieldName(field)?.id === from.id
  if (PARAMETER_SCOPES.has(parent.type)) {
    return isFrom('body') ||
      isFrom('accessors') ||
      from.type === 'arrow_expression_clause' ||
      from.type === 'constructor_initializer' ||
      from.type === 'block'
      ? findParameter(parent.childForFieldName('parameters'), name)
      : null
  }
  switch (parent.type) {
    case 'parameter':
    case 'parameter_list':
    case 'catch_declaration':
      return isFrom('name') ? from : null
    case 'catch_clause':
      return from.type === 'catch_declaration'
        ? null
        : named(
            parent.namedChildren.find((child) => child?.type === 'catch_declaration'),
            name
          )
    case 'foreach_statement': {
      const left = parent.childForFieldName('left')
      return (isFrom('body') || isFrom('left')) && left?.text === name ? left : null
    }
    case 'for_statement':
    case 'using_statement':
    case 'fixed_statement':
      return from.type === 'variable_declaration' ? null : findVariableInStatement(parent, name)
    case 'variable_declaration':
      return /^(?:local_declaration|for|using|fixed)_statement$/.test(parent.parent?.type ?? '')
        ? findVariable(parent, name, from)
        : null
    case 'preproc_if':
    case 'preproc_elif':
    case 'preproc_else':
      // Sibling branches are mutually exclusive. Only follow the branch containing the cursor.
      return isFrom('alternative') ? null : earlierLocal(parent, name, from)
    case 'compilation_unit':
      return from.type === 'global_statement' || from.type === 'preproc_if'
        ? earlierLocal(parent, name, from)
        : null
    case 'block':
    case 'switch_section':
    case 'switch_body':
      return earlierLocal(parent, name, from)
    default:
      return null
  }
}

function earlierLocal(scope: Node, name: string, until?: Node): Node | null {
  for (const child of scope.namedChildren) {
    if (child?.id === until?.id) {
      break
    }
    const statement = child?.type === 'global_statement' ? child.firstNamedChild : child
    // Locals declared directly in a switch section remain in scope in later sections.
    const variable =
      statement?.type === 'switch_section'
        ? earlierLocal(statement, name)
        : statement?.type === 'local_declaration_statement'
          ? findVariableInStatement(statement, name)
          : null
    if (variable) {
      return variable
    }
  }
  return null
}

function named(node: Node | null | undefined, name: string): Node | null {
  const identifier = node?.childForFieldName('name')
  return identifier?.text === name ? identifier : null
}

function findParameter(parameters: Node | null, name: string): Node | null {
  if (parameters?.type === 'implicit_parameter') {
    return parameters.text === name ? parameters : null
  }
  for (const parameter of parameters?.namedChildren ?? []) {
    const match = parameter?.type === 'parameter' && named(parameter, name)
    if (match) {
      return match
    }
  }
  // A params array stores its name directly on the parameter list.
  return named(parameters, name)
}

function findVariableInStatement(statement: Node, name: string): Node | null {
  const declaration = statement.namedChildren.find(
    (child) => child?.type === 'variable_declaration'
  )
  return declaration ? findVariable(declaration, name) : null
}

function findVariable(declaration: Node, name: string, until?: Node): Node | null {
  for (const child of declaration.namedChildren) {
    if (child?.type === 'variable_declarator') {
      const match = named(child, name)
      if (match) {
        return match
      }
    }
    if (child?.id === until?.id) {
      break
    }
  }
  return null
}

/** Only a bare call or method group argument can match here, never `obj.Run()` or `obj?.Run()`. */
export function findCSharpLocalFunction(user: Node | null, names: Node[]): Node | null {
  if (user?.type !== 'identifier') {
    return null
  }
  const reference = user.parent?.type === 'generic_name' ? user.parent : user
  const parent = reference.parent
  if (
    parent?.type !== 'invocation_expression' &&
    !(parent?.type === 'argument' && parent.childForFieldName('name')?.id !== reference.id)
  ) {
    return null
  }

  const byBlock = new Map<number, Node>()
  let topLevel: Node | null = null
  for (const name of names) {
    const owner = name.parent?.parent
    if (owner?.type === 'block') {
      byBlock.set(owner.id, name)
    } else if (owner?.type === 'global_statement') {
      topLevel = name
    }
  }
  for (let scope = parent.parent; scope; scope = scope.parent) {
    // Top-level statements share a scope that does not extend into types in the same file.
    const local = scope.type === 'global_statement' ? topLevel : byBlock.get(scope.id)
    if (!local) {
      continue
    }
    // Variables and parameters cannot bind a name with explicit type arguments.
    const statement = reference === user ? scope.childWithDescendant(user) : null
    return statement && hasShadowingBinding(statement, user) ? null : local
  }
  return null
}

const CSHARP_BINDING_SCOPE =
  /^(?:block|lambda_expression|anonymous_method_expression|local_function_statement|catch_clause|switch_section|switch_expression_arm|(?:for|foreach|while|do|using|fixed)_statement)$/

function hasShadowingBinding(statement: Node, user: Node): boolean {
  const symbol = user.text
  const bindings = statement.descendantsOfType([
    'variable_declarator',
    'parameter',
    'implicit_parameter',
    'foreach_statement',
    'catch_declaration',
    'declaration_expression',
    'declaration_pattern',
    'recursive_pattern',
    'tuple_pattern'
  ])
  return bindings.some((binding) => {
    if (!binding) {
      return false
    }
    if (binding.type === 'foreach_statement') {
      return (
        binding.childForFieldName('left')?.text === symbol &&
        binding.childForFieldName('body')?.id === binding.childWithDescendant(user)?.id
      )
    }
    const names =
      binding.type === 'implicit_parameter' ? [binding] : binding.childrenForFieldName('name')
    if (!names.some((name) => name?.text === symbol)) {
      return false
    }
    // A pattern or out variable may occur deep inside an expression in a sibling function.
    for (let scope = binding.parent; scope; scope = scope.parent) {
      if (/^preproc_(?:if|elif|else)$/.test(scope.type)) {
        const branch = scope.childWithDescendant(user)
        return !!branch && branch.id !== scope.childForFieldName('alternative')?.id
      }
      if (
        scope.type === 'foreach_statement' &&
        scope.childForFieldName('left')?.id === scope.childWithDescendant(binding)?.id
      ) {
        return scope.childForFieldName('body')?.id === scope.childWithDescendant(user)?.id
      }
      if (CSHARP_BINDING_SCOPE.test(scope.type)) {
        return scope.childWithDescendant(user) !== null
      }
    }
    return false
  })
}
