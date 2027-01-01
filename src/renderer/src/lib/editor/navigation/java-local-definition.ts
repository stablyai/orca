import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import type { SameFileDefinitions } from './same-file-definition-scan'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'

/** Their `name` field is a parameter or local variable. In any other node it is a type, a member or a call. */
const VARIABLE_TYPE =
  /^(?:formal_parameter|catch_formal_parameter|resource|enhanced_for_statement|instanceof_expression|variable_declarator)$/
/** Code inside these cannot use the local variables around them. */
const STATIC_TYPE = /^(?:enum|interface|record|annotation_type)_declaration$/

/** The parameter or local variable that the plain name at the 1-based cursor means or declares. */
export function findJavaLocalDeclaration(user: Node, symbolName: string): Node | null {
  if (user.type !== 'identifier' || !isVariableName(user)) {
    return null
  }
  const crossedClasses: Node[] = []
  for (let node = user; node.parent; node = node.parent) {
    const { parent } = node
    const declared = findVisibleName(parent, node, symbolName)
    if (declared) {
      const isHidden = crossedClasses.some((body) => hasField(body, symbolName))
      // `case RED:` means the enum constant unless `RED` is a local constant.
      const isEnumConstant =
        user.parent?.type === 'switch_label' && !hasModifier(declared.parent?.parent, 'final')
      return isHidden || isEnumConstant ? null : declared
    }
    if (STATIC_TYPE.test(parent.type)) {
      return null
    }
    if (parent.type === 'class_body') {
      crossedClasses.push(parent)
    }
  }
  return null
}

// Only a static import can turn an enum constant from another file into a plain name.
export function javaStaticImportOwners(user: Node): Set<string> | undefined {
  if (user.type !== 'identifier' || user.parent?.type === 'switch_label') {
    return undefined
  }
  const onImport = user.parent?.parent?.type === 'import_declaration' ? user.parent.parent : null
  if (!onImport && (!isVariableName(user) || mayHaveJavaMember(user))) {
    return undefined
  }
  const owners = new Set<string>()
  for (const statement of onImport ? [onImport] : user.tree.rootNode.namedChildren) {
    if (
      statement?.type !== 'import_declaration' ||
      !statement.children.some((c) => c?.type === 'static')
    ) {
      continue
    }
    const path = statement.namedChildren.find((c) => c?.type === 'scoped_identifier')
    if (!path) {
      continue
    }
    if (statement.namedChildren.some((c) => c?.type === 'asterisk')) {
      if (!onImport && owners.size < 64) {
        owners.add(path.text)
      }
    } else if (path.childForFieldName('name')?.text === user.text) {
      const owner = path.childForFieldName('scope')
      if (owner) {
        return new Set([owner.text])
      }
    }
  }
  return owners.size ? owners : undefined
}

function mayHaveJavaMember(user: Node): boolean {
  for (let parent = user.parent; parent; parent = parent.parent) {
    // An inherited field shadows a static import. Keep normal lookup without a type hierarchy.
    if (
      (parent.type.endsWith('_body') || parent.type === 'enum_body_declarations') &&
      [...findSupertypeNames(parent.parent)].some(Boolean)
    ) {
      return true
    }
    if (
      parent.type === 'enum_body' &&
      parent.namedChildren.some(
        (child) =>
          child?.type === 'enum_constant' && child.childForFieldName('name')?.text === user.text
      )
    ) {
      return true
    }
  }
  return false
}

/** After a syntax error the class bodies may be read wrong, so then no field counts as out of scope. */
export function isJavaFieldOutOfScope(name: Node, user: Node): boolean {
  if (name.parent?.type !== 'variable_declarator' || user.tree.rootNode.hasError) {
    return false
  }
  const members = name.parent.parent?.parent
  // Enum constant bodies also see the fields declared after the constants.
  const body = members?.type === 'enum_body_declarations' ? members.parent : members
  return Boolean(body && (user.startIndex < body.startIndex || user.endIndex > body.endIndex))
}

/** Only an imported enum constant beats this file's own field, which a static import set aside. */
export function keepsJavaField(
  sameFile: SameFileDefinitions | null,
  directHits: SymbolDefinitionTarget[]
): boolean {
  return Boolean(
    sameFile?.javaStaticOwners &&
    sameFile.outOfScopeTargets.length > 0 &&
    !directHits[0]?.javaEnumOwner
  )
}

export function createJavaEnumOwnerReader(
  tree: Tree,
  owners: ReadonlySet<string>
): (node: Node) => string | null {
  const pkg = tree.rootNode.namedChildren.find((c) => c?.type === 'package_declaration')
  const packageName = pkg?.namedChildren.find(
    (c) => c?.type === 'identifier' || c?.type === 'scoped_identifier'
  )?.text
  return (node) => {
    if (!packageName || node.parent?.type !== 'enum_constant') {
      return null
    }
    const names: string[] = []
    for (let type = node.parent.parent; type && type.type !== 'program'; type = type.parent) {
      if (type.type.endsWith('_body') || type.type === 'enum_body_declarations') {
        continue
      }
      const name = type.childForFieldName('name')
      if (!name || (!STATIC_TYPE.test(type.type) && type.type !== 'class_declaration')) {
        return null
      }
      names.push(name.text)
    }
    const owner = [packageName, ...names.toReversed()].join('.')
    return owners.has(owner) ? owner : null
  }
}

/** False for `opts()`, `x.opts`, `Other::opts`, `@Ann(opts = 1)`, labels and the names of types and members. */
function isVariableName(user: Node): boolean {
  const parent = user.parent
  const isField = (field: string): boolean => parent?.childForFieldName(field)?.id === user.id
  switch (parent?.type) {
    case undefined:
    case 'scoped_identifier':
    case 'record_pattern':
    case 'labeled_statement':
    case 'break_statement':
    case 'continue_statement':
      return false
    case 'field_access':
      return !isField('field')
    case 'method_reference':
      // `opts::new` names a type.
      return parent?.firstNamedChild?.id === user.id && parent.lastChild?.type !== 'new'
    case 'element_value_pair':
      return !isField('key')
    case 'variable_declarator':
      return (
        !isField('name') || !/^(?:field|constant)_declaration$/.test(parent?.parent?.type ?? '')
      )
    default:
      return !isField('name') || VARIABLE_TYPE.test(parent?.type ?? '')
  }
}

function hasModifier(declaration: Node | null | undefined, modifier: string): boolean {
  const modifiers = declaration?.firstNamedChild
  return (
    modifiers?.type === 'modifiers' && modifiers.children.some((word) => word?.type === modifier)
  )
}

/** The name that `parent` itself binds where its child `from` stands. */
function findVisibleName(parent: Node, from: Node, name: string): Node | null {
  const isFrom = (...fields: string[]): boolean =>
    fields.some((field) => parent.childForFieldName(field)?.id === from.id)
  switch (parent.type) {
    case 'method_declaration':
    case 'constructor_declaration':
    case 'record_declaration':
    case 'lambda_expression':
      return isFrom('parameters', 'body')
        ? findDeclaredName(parent.childForFieldName('parameters'), name)
        : null
    case 'local_variable_declaration':
    case 'resource_specification':
      return findFirst(listBefore(parent, from).concat(from), (node) =>
        findDeclaredName(node, name)
      )
    case 'block':
    case 'constructor_body':
    case 'switch_block_statement_group':
    case 'switch_rule':
    case 'switch_label':
      return findFirst(listBefore(parent, from), (node) => findNameForNext(node, name))
    case 'switch_block':
      // `case 1: int x; break; case 2: x = 2;` is one scope, but patterns stay in their own `case`.
      return findFirst(listBefore(parent, from), (group) =>
        findFirst(group.namedChildren, (node) =>
          node.type === 'local_variable_declaration' ? findDeclaredName(node, name) : null
        )
      )
    case 'for_statement': {
      // `local_variable_declaration` has already looked in the part of `init` before the name.
      if (isFrom('init')) {
        return null
      }
      const declared = findDeclaredName(parent.childForFieldName('init'), name)
      return declared || !isFrom('body', 'update') ? declared : findTestedName(parent, name, true)
    }
    case 'enhanced_for_statement':
      return isFrom('name', 'body') ? findDeclaredName(parent, name) : null
    case 'try_with_resources_statement':
      return isFrom('body') ? findDeclaredName(parent.childForFieldName('resources'), name) : null
    case 'catch_clause':
      return findFirst(parent.namedChildren, (node) =>
        node.type === 'catch_formal_parameter' ? findDeclaredName(node, name) : null
      )
    case 'if_statement':
    case 'ternary_expression':
      return isFrom('consequence', 'alternative')
        ? findTestedName(parent, name, isFrom('consequence'))
        : null
    case 'while_statement':
      return isFrom('body') ? findTestedName(parent, name, true) : null
    case 'binary_expression':
      return isFrom('right') && /^(?:&&|\|\|)$/.test(operatorOf(parent) ?? '')
        ? findMatchedName(parent.childForFieldName('left'), name, operatorOf(parent) === '&&')
        : null
    case 'instanceof_expression':
      return isFrom('name') ? from : null
    case 'type_pattern':
    case 'record_pattern_component':
      return from.type === 'identifier' ? from : null
    default:
      return null
  }
}

/** The name that a statement or a `case` label binds for the code after it. */
function findNameForNext(node: Node, name: string): Node | null {
  switch (node.type) {
    case 'local_variable_declaration':
      return findDeclaredName(node, name)
    case 'switch_label':
      return findFirst(node.namedChildren, (child) => findNameForNext(child, name))
    case 'pattern':
      return findPatternName(node, name)
    case 'guard':
      return findMatchedName(node.firstNamedChild, name, true)
    case 'if_statement': {
      // `if (!(x instanceof Box box)) { return; }` leaves `box` to the statements after it.
      const skipsThen = endsInJump(node.childForFieldName('consequence'))
      const skipsElse = endsInJump(node.childForFieldName('alternative'))
      return skipsThen === skipsElse ? null : findTestedName(node, name, skipsElse)
    }
    case 'while_statement':
    case 'do_statement':
    case 'for_statement': {
      const tested = findTestedName(node, name, false)
      return tested && !hasOwnBreak(node) ? tested : null
    }
    default:
      return null
  }
}

/** Whether a `break` can end this loop while its condition is still true. */
function hasOwnBreak(loop: Node): boolean {
  return loop.descendantsOfType('break_statement').some((statement) => {
    let target = statement?.parent
    while (target && !/^(?:(?:enhanced_)?for|while|do)_statement$|^switch_/.test(target.type)) {
      target = target.parent
    }
    // `break outer;` ends another statement.
    return target?.id === loop.id && !statement?.firstNamedChild
  })
}

/** Whether this statement always leaves the code around it, so what follows runs only when it was skipped. */
function endsInJump(statement: Node | null): boolean {
  if (statement?.type === 'block') {
    return endsInJump(
      statement.namedChildren.findLast((child) => !child?.type.endsWith('_comment')) ?? null
    )
  }
  if (statement?.type === 'synchronized_statement') {
    return endsInJump(statement.childForFieldName('body'))
  }
  if (statement?.type === 'if_statement') {
    return (
      endsInJump(statement.childForFieldName('consequence')) &&
      endsInJump(statement.childForFieldName('alternative'))
    )
  }
  return /^(?:return|throw|break|continue|yield)_statement$/.test(statement?.type ?? '')
}

function findTestedName(statement: Node, name: string, outcome: boolean): Node | null {
  return findMatchedName(statement.childForFieldName('condition'), name, outcome)
}

/** The `instanceof` pattern variable that has a value when this condition is `outcome`. */
function findMatchedName(condition: Node | null, name: string, outcome: boolean): Node | null {
  switch (condition?.type) {
    case 'parenthesized_expression':
      return findFirst(condition.namedChildren, (child) => findMatchedName(child, name, outcome))
    case 'unary_expression':
      return operatorOf(condition) === '!'
        ? findMatchedName(condition.childForFieldName('operand'), name, !outcome)
        : null
    case 'binary_expression':
      return operatorOf(condition) === (outcome ? '&&' : '||')
        ? (findMatchedName(condition.childForFieldName('right'), name, outcome) ??
            findMatchedName(condition.childForFieldName('left'), name, outcome))
        : null
    case 'instanceof_expression':
      return outcome
        ? (findDeclaredName(condition, name) ??
            findPatternName(condition.childForFieldName('pattern'), name))
        : null
    case undefined:
    default:
      return null
  }
}

function findPatternName(pattern: Node | null, name: string): Node | null {
  const parts = pattern?.descendantsOfType(['type_pattern', 'record_pattern_component']) ?? []
  return findFirst(parts, ({ lastNamedChild }) =>
    lastNamedChild?.type === 'identifier' && lastNamedChild.text === name ? lastNamedChild : null
  )
}

/** The parameter, variable or resource called `name` in this declaration or list of them. */
function findDeclaredName(node: Node | null, name: string): Node | null {
  switch (node?.type) {
    case 'identifier':
      return node.text === name ? node : null
    case 'formal_parameters':
    case 'inferred_parameters':
    case 'spread_parameter':
    case 'resource_specification':
    case 'local_variable_declaration':
      return findFirst(node.namedChildren, (child) => findDeclaredName(child, name))
    case 'formal_parameter':
    case 'catch_formal_parameter':
    case 'resource':
    case 'enhanced_for_statement':
    case 'instanceof_expression':
    case 'variable_declarator':
      return findDeclaredName(node.childForFieldName('name'), name)
    case undefined:
    default:
      return null
  }
}

/** A field of an anonymous or local class, or of its supertypes in this file, hides the variables around that class. */
function hasField(classBody: Node, name: string): boolean {
  const typesInFile = classBody.tree.rootNode
    .descendantsOfType(['class_declaration', 'interface_declaration'])
    .map((node) => ({ node, typeName: node?.childForFieldName('name')?.text }))
  const owners = new Set([classBody.parent])
  // The loop also visits the supertypes that it adds.
  for (const owner of owners) {
    // An anonymous class has no `body` field.
    const body = owner?.childForFieldName('body') ?? classBody
    const field = body.namedChildren.find(
      (member) =>
        /^(?:field|constant)_declaration$/.test(member?.type ?? '') &&
        member?.childrenForFieldName('declarator').some((part) => findDeclaredName(part, name))
    )
    if (field) {
      if (body.id === classBody.id || !hasModifier(field, 'private')) {
        return true
      }
      // Subclasses inherit neither a private field nor the fields it hides.
      continue
    }
    const supertypes = findSupertypeNames(owner)
    for (const { node, typeName } of typesInFile) {
      if (typeName && supertypes.has(typeName)) {
        owners.add(node)
      }
    }
  }
  return false
}

function findSupertypeNames(owner: Node | null): Set<string | undefined> {
  const clauses = owner?.namedChildren.filter((child) =>
    /^(?:superclass|super_interfaces|extends_interfaces)$/.test(child?.type ?? '')
  )
  const types = clauses
    ?.flatMap((clause) => clause?.namedChildren ?? [])
    .flatMap((type) => (type?.type === 'type_list' ? type.namedChildren : type))
  // An anonymous class names its supertype in `type`.
  return new Set([...(types ?? []), owner?.childForFieldName('type') ?? null].map(findTypeName))
}

/** `C` for `C`, `p.C`, `C<String>` and `@Ann C`. */
function findTypeName(type: Node | null): string | undefined {
  switch (type?.type) {
    case 'type_identifier':
      return type.text
    case 'generic_type':
      return findTypeName(type.firstNamedChild)
    case 'scoped_type_identifier':
    case 'annotated_type':
      return findTypeName(type.lastNamedChild)
    case undefined:
    default:
      return undefined
  }
}

function listBefore(parent: Node, from: Node): (Node | null)[] {
  const siblings = parent.namedChildren
  return siblings.slice(
    0,
    siblings.findIndex((sibling) => sibling?.id === from.id)
  )
}

function findFirst(nodes: (Node | null)[], find: (node: Node) => Node | null): Node | null {
  for (const node of nodes) {
    const found = node && find(node)
    if (found) {
      return found
    }
  }
  return null
}

function operatorOf(expression: Node): string | undefined {
  return expression.childForFieldName('operator')?.type
}
