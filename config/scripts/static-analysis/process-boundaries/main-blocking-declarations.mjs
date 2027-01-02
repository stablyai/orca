import ts from 'typescript-api'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { unwrap } from '../module-requests/static-module-specifiers.mjs'

function hasModifier(node, kind) {
  return !!ts.getModifiers?.(node)?.some((modifier) => modifier.kind === kind)
}

function isFunctionLike(node) {
  node = unwrap(node)
  return !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
}

function targetModule(file, statement) {
  return statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
    ? sourceImportPath(file, statement.moduleSpecifier.text)?.replace(/\.[cm]?[jt]sx?$/, '')
    : undefined
}

/** [local name, name in the other module] of each value an import statement brings in. */
function importedNames(statement) {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined
  if (!clause || clause.isTypeOnly) {
    return []
  }
  const named =
    clause.namedBindings && ts.isNamedImports(clause.namedBindings)
      ? valueSpecifiers(clause.namedBindings).map(([imported, local]) => [local, imported])
      : []
  return clause.name ? [[clause.name.text, 'default'], ...named] : named
}

/** [name before `as`, name after it] of each specifier that is not type-only. */
function valueSpecifiers({ elements }) {
  return elements
    .filter((element) => !element.isTypeOnly)
    .map((element) => [(element.propertyName ?? element.name).text, element.name.text])
}

/** [name, node that holds the function] of each function a top-level statement declares. */
function declaredFunctions(statement) {
  if (ts.isFunctionDeclaration(statement) && statement.body) {
    return [[statement.name?.text ?? 'default', statement]]
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations
      .filter(({ name, initializer }) => ts.isIdentifier(name) && isFunctionLike(initializer))
      .map((declaration) => [declaration.name.text, declaration])
  }
  return isDefaultExpression(statement) && isFunctionLike(statement.expression)
    ? [['default', statement]]
    : []
}

function isDefaultExpression(statement) {
  return ts.isExportAssignment(statement) && !statement.isExportEquals
}

/** [local name, exported name] of this file's own functions and names that a statement exports. */
function localExports(statement) {
  if (isDefaultExpression(statement)) {
    const target = unwrap(statement.expression)
    return ts.isIdentifier(target)
      ? [[target.text, 'default']]
      : declaredFunctions(statement).map(([name]) => [name, 'default'])
  }
  if (ts.isExportDeclaration(statement)) {
    const { exportClause, isTypeOnly, moduleSpecifier } = statement
    return !isTypeOnly && !moduleSpecifier && exportClause && ts.isNamedExports(exportClause)
      ? valueSpecifiers(exportClause)
      : []
  }
  if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
    return []
  }
  const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
  return declaredFunctions(statement).map(([name]) => [name, isDefault ? 'default' : name])
}

function bindingNames(name) {
  return ts.isIdentifier(name)
    ? [name.text]
    : name.elements
        .filter((element) => ts.isBindingElement(element))
        .flatMap((element) => bindingNames(element.name))
}

/** Value names a statement both declares and exports, functions or not. */
function exportedDeclarationNames(statement) {
  if (
    !hasModifier(statement, ts.SyntaxKind.ExportKeyword) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement)
  ) {
    return []
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) => bindingNames(name))
  }
  if (!statement.name || !ts.isIdentifier(statement.name)) {
    return []
  }
  return [hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? 'default' : statement.name.text]
}

/**
 * Top-level functions with their ranges and runtime references, export names and re-exports. `identifiers` are the
 * file's value references (extractUseFacts). Names match file-wide, like the direct collectors: a local or
 * parameter reusing a helper's name is counted (never missed).
 */
export function extractDeclarationFacts(file, source, identifiers) {
  const functions = []
  const exportNames = new Map()
  const reexports = []
  const imports = new Map()
  const explicitExports = new Set()
  for (const statement of source.statements) {
    const target = targetModule(file, statement)
    for (const [local, name] of target ? importedNames(statement) : []) {
      imports.set(local, { target, name })
    }
    for (const [name, node] of declaredFunctions(statement)) {
      const start = node.getStart(source)
      const end = node.getEnd()
      const inside = identifiers.filter(({ position }) => position >= start && position < end)
      functions.push({ name, start, end, references: new Set(inside.map(({ name }) => name)) })
    }
    for (const [local, exported] of localExports(statement)) {
      exportNames.set(local, [...(exportNames.get(local) ?? []), exported])
      explicitExports.add(exported)
    }
    for (const name of exportedDeclarationNames(statement)) {
      explicitExports.add(name)
    }
    if (target && ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const { exportClause } = statement
      if (exportClause && ts.isNamespaceExport(exportClause)) {
        explicitExports.add(exportClause.name.text)
      } else {
        const names = exportClause ? valueSpecifiers(exportClause) : null
        reexports.push({ target, names })
        for (const [, name] of names ?? []) {
          explicitExports.add(name)
        }
      }
    }
  }
  // An import exported by its local name (`import { a } from './b'; export { a }`) is a re-export too.
  for (const [local, exported] of exportNames) {
    const imported = imports.get(local)
    if (imported) {
      reexports.push({
        target: imported.target,
        names: exported.map((name) => [imported.name, name])
      })
    }
  }
  return { functions, exportNames, reexports, explicitExports }
}
