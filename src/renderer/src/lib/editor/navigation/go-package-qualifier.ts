import type { Node, Tree } from '@vscode/tree-sitter-wasm'

/** The `store` of `store.New`, when it names an imported package rather than a value. */
export type GoPackageQualifier = {
  name: string
  /** Import path when the file renames the import, so `name` may differ from the package clause. */
  aliasedPath: string | null
  /** True when the import path does not spell `name`, so a package-level variable in a sibling file could also bind it. */
  isInferred: boolean
}

const MAJOR_VERSION_SEGMENT = /^v\d+$/
const QUALIFIED_NODE_TYPES = ['selector_expression', 'qualified_type']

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
  if (!qualifier || qualifier.id === symbol.id || isDeclaredInFile(qualifier)) {
    return null
  }
  const name = qualifier.text
  const unaliasedPaths: string[] = []
  for (const spec of tree.rootNode.descendantsOfType('import_spec')) {
    const path = spec?.childForFieldName('path')?.text.slice(1, -1)
    if (!spec || !path) {
      continue
    }
    const alias = spec.childForFieldName('name')
    if (!alias) {
      unaliasedPaths.push(path)
    } else if (alias.text === name) {
      return { name, aliasedPath: path, isInferred: false }
    }
  }
  if (unaliasedPaths.some((path) => likelyPackageNames(path).includes(name))) {
    return { name, aliasedPath: null, isInferred: false }
  }
  // Go rejects unused imports, so one whose likely names never appear must be used under another name.
  const usedNames = new Set(
    tree.rootNode.descendantsOfType(QUALIFIED_NODE_TYPES).map((node) => readQualifier(node)?.text)
  )
  return unaliasedPaths.some((path) => !likelyPackageNames(path).some((n) => usedNames.has(n)))
    ? { name, aliasedPath: null, isInferred: true }
    : null
}

/** Whether a file with this package clause, in this directory, can belong to the imported package. */
export function matchesGoPackageQualifier(
  { name, aliasedPath }: GoPackageQualifier,
  packageName: string | null,
  directory: string
): boolean {
  // `goimports` spells out a package name that differs from its path, so an alias may match too.
  if (aliasedPath === null || packageName === name) {
    return packageName === name
  }
  // An external test package shares the imported directory but cannot itself be imported.
  if (packageName?.endsWith('_test')) {
    return false
  }
  const segments = aliasedPath.split('/')
  const tail = segments.slice(MAJOR_VERSION_SEGMENT.test(segments.at(-1) ?? '') ? -2 : -1).join('/')
  return packageName === likelyPackageNames(aliasedPath)[0] || `/${directory}`.endsWith(`/${tail}`)
}

/** `x/store/v2` is usually package `store`, sometimes `v2`; `gopkg.in/yaml.v3` is `yaml`. */
function likelyPackageNames(importPath: string): string[] {
  const segments = importPath.split('/')
  const last = segments.at(-1) ?? ''
  const parent = segments.at(-2)
  return parent && MAJOR_VERSION_SEGMENT.test(last) ? [parent, last] : [last.replace(/\.v\d+$/, '')]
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
