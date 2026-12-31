import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { foldNameSeparators } from './definition-candidate-ranking'

/** The `store` of `store.New`, when it names an imported package rather than a value. */
export type GoPackageQualifier = {
  name: string
  importPath: string
  /** The file renames the import, so `name` may differ from the package clause. */
  isAliased: boolean
}

const MAJOR_VERSION_SEGMENT = /^v\d+$/
const PACKAGE_DECLARATION_PART =
  /^(?:(?:var|const|type)_(?:declaration|spec)|var_spec_list|type_alias)$/
const OTHER_DECLARATION_TYPE = /^(?!import_)\w+_declaration$/

/** Finds the imported package that qualifies the symbol at the 1-based cursor. */
export function findGoPackageQualifier(
  tree: Tree,
  symbolName: string,
  lineNumber: number,
  column: number
): GoPackageQualifier | null {
  // The cursor may sit just after the last character of the symbol.
  const symbol = [column - 1, column - 2]
    .filter((index) => index >= 0)
    .map((index) => tree.rootNode.descendantForPosition({ row: lineNumber - 1, column: index }))
    .find((node) => node?.text === symbolName)
  const qualifier = symbol && readQualifier(symbol.parent)
  if (!qualifier || qualifier.id === symbol.id) {
    return null
  }
  const imported = findImportedPackage(tree, qualifier.text)
  return imported && !isDeclaredInFile(qualifier) ? imported : null
}

function findImportedPackage(tree: Tree, name: string): GoPackageQualifier | null {
  let unaliased: GoPackageQualifier | null = null
  for (const spec of listImportSpecs(tree)) {
    const importPath = spec?.childForFieldName('path')?.text.slice(1, -1)
    // cgo's `C` also reaches this package's own `//export` functions.
    if (!spec || !importPath || importPath === 'C') {
      continue
    }
    const alias = spec.childForFieldName('name')
    if (alias?.text === name) {
      return { name, importPath, isAliased: true }
    }
    if (!alias && likelyPackageNames(importPath).includes(name)) {
      unaliased = { name, importPath, isAliased: false }
    }
  }
  // An unaliased import whose path does not spell `name` stays unrecognized: `name` could be a sibling file's variable.
  return unaliased
}

/** Go puts imports before every other declaration, so the rest of the file is never walked. */
function listImportSpecs(tree: Tree): (Node | null)[] {
  const specs: (Node | null)[] = []
  let node = tree.rootNode.firstNamedChild
  while (node && !OTHER_DECLARATION_TYPE.test(node.type)) {
    specs.push(...node.descendantsOfType('import_spec'))
    node = node.nextNamedSibling
  }
  return specs
}

/** Whether only a version folder spells the name: `v2` for `store/v2`, whose package is usually `store`. */
export function isNamedByVersionFolder({ name, isAliased }: GoPackageQualifier): boolean {
  return !isAliased && MAJOR_VERSION_SEGMENT.test(name)
}

/** Whether a file with this package clause, in this directory, can belong to the imported package. */
export function matchesGoPackageQualifier(
  qualifier: GoPackageQualifier,
  packageName: string | null,
  directory: string
): boolean {
  // `goimports` spells out a package name that differs from its path, so an alias may match too.
  if (!qualifier.isAliased || packageName === qualifier.name) {
    return packageName === qualifier.name
  }
  // An external test package shares the imported directory but cannot itself be imported.
  if (packageName?.endsWith('_test')) {
    return false
  }
  return (
    packageName === likelyPackageNames(qualifier.importPath)[0] ||
    // `my-app` often holds package `myapp`.
    (packageName !== null &&
      foldNameSeparators(packageName) ===
        foldNameSeparators(lastNamedSegment(qualifier.importPath))) ||
    isImportedDirectory(qualifier, directory)
  )
}

/** Whether the directory ends like the import path; a major version may have no folder of its own. */
export function isImportedDirectory(
  { importPath }: GoPackageQualifier,
  directory: string
): boolean {
  const segments = importPath.split('/')
  const isVersioned = MAJOR_VERSION_SEGMENT.test(segments.at(-1) ?? '')
  const tails = isVersioned ? [segments.slice(-2), segments.slice(-2, -1)] : [segments.slice(-1)]
  return tails.some((tail) => `/${directory}`.endsWith(`/${tail.join('/')}`))
}

/** `goimports`' rule: `store/v2` is `store`, `yaml.v3` is `yaml`, `go-redis` is `redis`. It aliases any other name.
 * The package in a version folder is sometimes `v2` itself. */
function likelyPackageNames(importPath: string): string[] {
  const last = importPath.slice(importPath.lastIndexOf('/') + 1)
  const named = lastNamedSegment(importPath)
  const assumedName = named.replace(/^go-/, '').replace(/\W.*$/, '')
  return named === last ? [assumedName] : [assumedName, last]
}

/** The last path segment that is not a major version: `my-app` for `my-app/v2`. */
function lastNamedSegment(importPath: string): string {
  const segments = importPath.split('/')
  const last = segments.at(-1) ?? ''
  return MAJOR_VERSION_SEGMENT.test(last) ? (segments.at(-2) ?? last) : last
}

function readQualifier(node: Node | null): Node | null {
  const qualifier = node?.childForFieldName(node.type === 'qualified_type' ? 'package' : 'operand')
  return qualifier?.type === 'identifier' || qualifier?.type === 'package_identifier'
    ? qualifier
    : null
}

/** True when a declaration in this file binds the qualifier where it is used, which hides an import. */
function isDeclaredInFile(qualifier: Node): boolean {
  return (
    findGoLocalDeclaration(qualifier) !== null ||
    // Package-level declarations are visible above their own line too.
    qualifier.tree.rootNode.namedChildren.some(
      (declaration) => declaration && findDeclaredName(declaration, qualifier.text)
    )
  )
}

/** The name of the parameter, variable, constant or type inside a function that `user` means or declares. */
export function findGoLocalDeclaration(user: Node): Node | null {
  // `_` discards a value, so no use of it means a declaration.
  const declared =
    user.text !== '_' && /^(?:package_|type_)?identifier$/.test(user.type) && !isMemberName(user)
      ? findDeclarationInScope(user)
      : null
  let container = declared?.parent
  while (container && PACKAGE_DECLARATION_PART.test(container.type)) {
    container = container.parent
  }
  return container?.type === 'source_file' ? null : declared
}

function findDeclarationInScope(user: Node): Node | null {
  const name = user.text
  let node: Node | null = user
  for (; node?.parent && node.parent.type !== 'source_file'; node = node.parent) {
    // A label opens no scope: `retry: n, err := f()` reuses an `err` declared above it.
    if (node.parent.type === 'labeled_statement') {
      continue
    }
    // The alias of a type switch is in scope in the statements of a case, not in its list of types.
    if (node.parent.type === 'type_case' && node.type !== 'statement_list') {
      node = node.parent
      continue
    }
    if (node.parent.type === 'type_parameter_list') {
      const declared = findDeclaredName(node.parent, name)
      if (declared) {
        return declared
      }
      continue
    }
    const { id } = node
    const siblings = node.parent.namedChildren
    const visible = siblings.slice(0, siblings.findIndex((sibling) => sibling?.id === id) + 1)
    // In `switch v := f(); v := v.(type)` the second `v` hides the first.
    if (node.parent.type === 'type_switch_statement') {
      visible.reverse()
    }
    for (const sibling of visible) {
      const isOwn = sibling?.id === id
      const declared =
        sibling && (isOwn ? findOwnName(node, user) : findNameDeclaredFor(sibling, node, name))
      if (declared) {
        // `x, err := f()` reuses an `err` from the function's signature or from the `case` it is in.
        const isReuse =
          node.parent.type === 'statement_list' &&
          declared.parent?.parent?.type === 'short_var_declaration'
        return (isReuse && findNameSharedWithBody(node.parent, name)) || declared
      }
    }
  }
  return null
}

/** The name when `user` is it, or when a type names itself, as in `type node struct { next *node }`. */
function findOwnName(declaration: Node, user: Node): Node | null {
  const isSwitchAlias =
    declaration.type === 'expression_list' && declaration.parent?.type === 'type_switch_statement'
  const own = isSwitchAlias
    ? findListedName(declaration, user.text)
    : findDeclaredName(declaration, user.text)
  return own?.id === user.id || /^type_(?:spec|alias)$/.test(declaration.type) ? own : null
}

/** `store.Name` is a type of that package. `Config{name: 1}` sets a field, while `map[string]int{name: 1}` reads the variable. */
function isMemberName(user: Node): boolean {
  if (user.parent?.type === 'qualified_type') {
    return user.parent.childForFieldName('name')?.id === user.id
  }
  const element = user.parent?.type === 'literal_element' ? user.parent : null
  const keyed = element?.parent
  if (keyed?.type !== 'keyed_element' || keyed.firstNamedChild?.id !== element?.id) {
    return false
  }
  const literalType = keyed.parent?.parent?.childForFieldName('type')?.type ?? ''
  return !/^(?:map|slice|array|implicit_length_array)_type$/.test(literalType)
}

/** The parameter, named result, type switch alias or received value in the same scope as these statements. */
function findNameSharedWithBody(statements: Node, name: string): Node | null {
  const body = statements.parent
  const outer = body?.parent
  for (const part of [...(body?.namedChildren ?? []), ...(outer?.namedChildren ?? [])]) {
    let declared: Node | null = null
    if (part?.type === 'parameter_list' || part?.type === 'receive_statement') {
      declared = findDeclaredName(part, name)
    } else if (part?.type === 'expression_list' && outer?.type === 'type_switch_statement') {
      declared = findListedName(part, name)
    }
    if (declared) {
      return declared
    }
  }
  return null
}

function findNameDeclaredFor(declaration: Node, user: Node, name: string): Node | null {
  switch (declaration.type) {
    // Parameters and results are in scope only in the body, not in the rest of the signature.
    case 'parameter_list':
      return user.type === 'block' ? findDeclaredName(declaration, name) : null
    case 'parameter_declaration':
    case 'variadic_parameter_declaration':
      return null
    // `switch store := v.(type)` binds in the cases, not in `v`.
    case 'expression_list':
      return /^(?:type|default)_case$/.test(user.type) ? findListedName(declaration, name) : null
    default:
      return findDeclaredName(declaration, name)
  }
}

function findDeclaredName(node: Node, name: string): Node | null {
  switch (node.type) {
    case 'short_var_declaration':
      return findListedName(node.childForFieldName('left'), name)
    case 'range_clause':
    case 'receive_statement':
      // `for store = range all` and `case store = <-all` assign a variable declared elsewhere.
      return node.children.some((child) => child?.type === ':=')
        ? findListedName(node.childForFieldName('left'), name)
        : null
    case 'for_clause': {
      const initializer = node.childForFieldName('initializer')
      return initializer && findDeclaredName(initializer, name)
    }
    case 'var_declaration':
    case 'var_spec_list':
    case 'const_declaration':
    case 'type_declaration':
    case 'labeled_statement':
    case 'parameter_list':
    case 'type_parameter_list':
      for (const child of node.namedChildren) {
        const declared = child && findDeclaredName(child, name)
        if (declared) {
          return declared
        }
      }
      return null
    case 'var_spec':
    case 'const_spec':
    case 'type_spec':
    case 'type_alias':
    case 'function_declaration':
    case 'parameter_declaration':
    case 'variadic_parameter_declaration':
    case 'type_parameter_declaration':
      return node.childrenForFieldName('name').find((child) => child?.text === name) ?? null
    default:
      return null
  }
}

function findListedName(list: Node | null, name: string): Node | null {
  return list?.namedChildren.find((child) => child?.text === name) ?? null
}
