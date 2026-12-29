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
  const name = qualifier.text
  for (let node: Node | null = qualifier; node?.parent; node = node.parent) {
    const { parent } = node
    // Package-level declarations are visible above their own line too.
    const isPackageLevel = parent.type === 'source_file'
    for (const sibling of parent.namedChildren) {
      if (sibling?.id === node.id) {
        if (isPackageLevel) {
          continue
        }
        break
      }
      if (sibling && bindsNameFor(sibling, node, name)) {
        return true
      }
    }
  }
  return false
}

function bindsNameFor(declaration: Node, user: Node, name: string): boolean {
  switch (declaration.type) {
    // Parameters and results are in scope only in the body, not in the rest of the signature.
    case 'parameter_list':
      return user.type === 'block' && declaresName(declaration, name)
    case 'parameter_declaration':
    case 'variadic_parameter_declaration':
      return false
    // `switch store := v.(type)` binds in the cases, not in `v`.
    case 'expression_list':
      return /^(?:type|default)_case$/.test(user.type) && listsName(declaration, name)
    default:
      return declaresName(declaration, name)
  }
}

function declaresName(node: Node, name: string): boolean {
  switch (node.type) {
    case 'short_var_declaration':
    case 'range_clause':
    case 'receive_statement': {
      const left = node.childForFieldName('left')
      return left !== null && listsName(left, name)
    }
    case 'for_clause': {
      const initializer = node.childForFieldName('initializer')
      return initializer !== null && declaresName(initializer, name)
    }
    case 'var_declaration':
    case 'var_spec_list':
    case 'const_declaration':
    case 'type_declaration':
    case 'labeled_statement':
    case 'parameter_list':
    case 'type_parameter_list':
      return node.namedChildren.some((child) => child !== null && declaresName(child, name))
    case 'var_spec':
    case 'const_spec':
    case 'type_spec':
    case 'type_alias':
    case 'function_declaration':
    case 'parameter_declaration':
    case 'variadic_parameter_declaration':
    case 'type_parameter_declaration':
      return node.childrenForFieldName('name').some((child) => child?.text === name)
    default:
      return false
  }
}

function listsName(list: Node, name: string): boolean {
  return list.namedChildren.some((child) => child?.text === name)
}
