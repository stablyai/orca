import type { Node } from '@vscode/tree-sitter-wasm'

/** The parameter or local variable that the plain name `user` means or declares, in C and C++. */
export function findCppLocalDeclaration(user: Node): Node | null {
  if (!isPlainName(user)) {
    return null
  }
  for (const { parent, from, inFunction } of findLevels(user).toReversed()) {
    const declared = findVisibleName(parent, from, user, inFunction)
    if (declared) {
      return declared
    }
    if (endsScope(parent)) {
      return null
    }
  }
  return null
}

type Level = { parent: Node; from: Node; inFunction: boolean }

/** The nodes around `user`, from the root down. Each `Node.parent` call searches from the root, so a climb is slow in a deep tree. */
function findLevels(user: Node): Level[] {
  const levels: Level[] = []
  let parent = user.tree.rootNode
  let inFunction = false
  while (parent.id !== user.id) {
    const from = parent.childWithDescendant(user)
    if (!from) {
      break
    }
    if (parent.type === 'compound_statement') {
      inFunction = !isClassBody(levels.at(-1)?.parent)
    }
    levels.push({ parent, from, inFunction })
    parent = from
  }
  return levels
}

/** `FOREACH(item, list) { … }` parses as a function without a type. The names around it are visible inside. */
function endsScope(node: Node): boolean {
  return (
    node.type === 'field_declaration_list' ||
    (node.type === 'function_definition' && node.childForFieldName('type') !== null) ||
    // In an unfinished file, an error can hold the end of one function and the start of the next.
    (node.type === 'ERROR' && node.startPosition.row !== node.endPosition.row)
  )
}

/** The parser reads `buf` as a type in `sizeof(buf)`, `(buf) - 1` and `string s(buf);`. */
function isPlainName(user: Node): boolean {
  // `ns::max<int>` and `ns::list<int>` put the name one level deeper.
  const outer = /^template_(?:function|type)$/.test(user.parent?.type ?? '') ? user.parent : user
  const parentType = outer?.parent?.type ?? ''
  if (user.type === 'type_identifier') {
    return !/^(?:qualified_identifier|alias_declaration|(?:struct|class|union|enum)_specifier)$/.test(
      parentType
    )
  }
  return (
    user.type === 'identifier' &&
    !/^(?:qualified_identifier|destructor_name|attribute|preproc_\w+)$/.test(parentType)
  )
}

/** The name that `parent` itself binds where its child `from` stands. */
function findVisibleName(parent: Node, from: Node, user: Node, inFunction: boolean): Node | null {
  const { text: name } = user
  const isFrom = (field: string): boolean => parent.childForFieldName(field)?.id === from.id
  if (parent.type === 'compound_statement' || isTransparent(parent)) {
    // The other branches of an `#if` are never compiled together with this one.
    return inFunction && !isFrom('alternative')
      ? findInStatements(statementsBefore(parent, from), name)
      : null
  }
  switch (parent.type) {
    case 'declaration':
      return inFunction ? findInDeclaration(parent, name, user) : null
    case 'for_statement':
      return isFrom('initializer')
        ? null
        : findInDeclaration(parent.childForFieldName('initializer'), name)
    case 'for_range_loop':
      return (
        (isFrom('right') ? null : findDeclaredName(parent.childForFieldName('declarator'), name)) ??
        findInDeclaration(parent.childForFieldName('initializer'), name)
      )
    case 'condition_clause':
      return isFrom('value')
        ? findInDeclaration(parent.childForFieldName('initializer'), name)
        : null
    case 'if_statement':
    case 'while_statement':
    case 'switch_statement': {
      const condition = isFrom('condition') ? null : parent.childForFieldName('condition')
      return (
        findInDeclaration(condition?.childForFieldName('value'), name) ??
        findInDeclaration(condition?.childForFieldName('initializer'), name)
      )
    }
    case 'catch_clause':
      return isFrom('body') ? findParameter(parent.childForFieldName('parameters'), name) : null
    case 'lambda_expression':
      if (isFrom('captures')) {
        return null
      }
      return (
        (isFrom('body')
          ? (findParameter(findParameterList(parent.childForFieldName('declarator')), name) ??
            findInitializedCapture(parent.childForFieldName('captures'), name))
          : null) ?? findParameter(parent.childForFieldName('template_parameters'), name)
      )
    case 'lambda_capture_initializer':
      return isFrom('left') ? user : null
    case 'function_definition':
      return isFrom('type') || isFrom('declarator')
        ? null
        : findParameter(findParameterList(parent.childForFieldName('declarator')), name)
    case 'function_declarator':
    case 'lambda_declarator':
      return isFrom('declarator') || isFrom('parameters')
        ? null
        : findParameter(parent.childForFieldName('parameters'), name)
    case 'parameter_list':
      return findParameter(parent, name, user)
    default:
      return null
  }
}

/** `class API Widget { … }` parses as a function called `Widget` without parameters. */
function isClassBody(owner: Node | undefined): boolean {
  return (
    owner?.type === 'function_definition' &&
    findParameterList(owner.childForFieldName('declarator')) === null
  )
}

function statementsBefore(block: Node, from: Node): Node[] {
  return block.namedChildren.filter(
    (child): child is Node => child !== null && child.startIndex < from.startIndex
  )
}

/** The last declaration of `name`, also inside an `#if`, a label or an earlier `case` of the same `switch`. */
function findInStatements(statements: (Node | null)[], name: string): Node | null {
  for (const statement of statements.toReversed()) {
    const declared = isTransparent(statement)
      ? findInStatements(statement?.namedChildren ?? [], name)
      : findInDeclaration(statement, name)
    if (declared) {
      return declared
    }
  }
  return null
}

function isTransparent(statement: Node | null): boolean {
  return /^(?:preproc_(?:if|ifdef|else|elif|elifdef)|(?:case|labeled)_statement)$/.test(
    statement?.type ?? ''
  )
}

/** `int opts[opts]` reads an outer `opts` in the brackets. */
function isVisibleAt(name: Node, user: Node): boolean {
  const declarator = name.parent?.type === 'array_declarator' ? name.parent : name
  return name.id === user.id || declarator.endIndex <= user.startIndex
}

/** A name is visible from its declarator on, so `T *p = malloc(sizeof *p)` reads the new `p`. */
function findInDeclaration(
  statement: Node | null | undefined,
  name: string,
  user?: Node
): Node | null {
  const declaration = statement?.type === 'init_statement' ? statement.firstNamedChild : statement
  if (declaration?.type === 'alias_declaration') {
    const alias = declaration.childForFieldName('name')
    return alias?.text === name ? alias : null
  }
  if (declaration?.type !== 'declaration') {
    return null
  }
  const names = declaration
    .childrenForFieldName('declarator')
    .map((declarator) => findDeclaredName(declarator, name))
  return names.findLast((node) => node && (!user || isVisibleAt(node, user))) ?? null
}

function findParameter(list: Node | null, name: string, user?: Node): Node | null {
  const names = (list?.namedChildren ?? []).map((parameter) =>
    findDeclaredName(parameter?.childForFieldName('declarator') ?? null, name, true)
  )
  return names.find((node) => node && (!user || isVisibleAt(node, user))) ?? null
}

/** `int *(*make(int size))[2]` nests the parameters of `make` inside other declarators. */
function findParameterList(declarator: Node | null): Node | null {
  if (!declarator) {
    return null
  }
  return (
    findParameterList(findInnerDeclarator(declarator)) ??
    (/^(?:function|lambda)_declarator$/.test(declarator.type)
      ? declarator.childForFieldName('parameters')
      : null)
  )
}

function findInitializedCapture(captures: Node | null, name: string): Node | null {
  const names = (captures?.namedChildren ?? []).map((capture) =>
    capture?.type === 'lambda_capture_initializer' ? capture.childForFieldName('left') : null
  )
  return names.find((node) => node?.text === name) ?? null
}

function findDeclaredName(declarator: Node | null, name: string, isParameter = false): Node | null {
  if (!declarator || declarator.type === 'identifier') {
    return declarator?.text === name && !isMacroName(declarator) ? declarator : null
  }
  if (declarator.type === 'structured_binding_declarator') {
    return declarator.namedChildren.find((child) => child?.text === name) ?? null
  }
  const inner = declarator.type.startsWith('abstract_') ? null : findInnerDeclarator(declarator)
  return inner && (isParameter || !isLocalPrototype(declarator, inner))
    ? findDeclaredName(inner, name, isParameter)
    : null
}

/** In `int sig UNUSED`, `void FAR *` and a line after a macro without a `;`, the parser takes the wrong word as the name. */
function isMacroName(name: Node): boolean {
  let first = name
  while (first.parent?.startIndex === name.startIndex) {
    first = first.parent
  }
  let last = name
  while (last.parent?.endIndex === name.endIndex) {
    last = last.parent
  }
  const before = first.previousSibling
  return (
    before?.type === 'ERROR' ||
    last.nextSibling?.type === 'ERROR' ||
    (before?.type === 'sized_type_specifier' &&
      before.lastNamedChild?.type === 'type_identifier') ||
    (before?.type === 'type_identifier' &&
      first.parent?.type === 'declaration' &&
      before.endPosition.row < name.startPosition.row)
  )
}

function findInnerDeclarator(declarator: Node): Node | null {
  return (
    declarator.childForFieldName('declarator') ??
    declarator.namedChildren.find(
      (child) => child && /^(?:identifier|(?!abstract_)\w+_declarator)$/.test(child.type)
    ) ??
    null
  )
}

/** `int run(int);` is a prototype, but `Lock guard(mutex);` parses the same way and is a variable. */
function isLocalPrototype(declarator: Node, inner: Node): boolean {
  if (declarator.type !== 'function_declarator' || inner.type !== 'identifier') {
    return false
  }
  const parameters = declarator.childForFieldName('parameters')?.namedChildren ?? []
  const isValue = (parameter: Node | null): boolean =>
    parameter!.namedChildren.every((part) =>
      /^(?:type_identifier|qualified_identifier|abstract_(?:function|array)_declarator)$/.test(
        part!.type
      )
    )
  return parameters.length === 0 || !parameters.every(isValue)
}
