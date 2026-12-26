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
  const exportAs = (local, exported) =>
    exportNames.set(local, [...(exportNames.get(local) ?? []), exported])
  const targetModule = (statement) =>
    statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? sourceImportPath(file, statement.moduleSpecifier.text)?.replace(/\.[cm]?[jt]sx?$/, '')
      : undefined
  const reserveBinding = (name) => {
    if (ts.isIdentifier(name)) {
      explicitExports.add(name.text)
    } else {
      for (const element of name.elements) {
        if (ts.isBindingElement(element)) {
          reserveBinding(element.name)
        }
      }
    }
  }
  const addFunction = (name, node) => {
    const start = node.getStart(source)
    const end = node.getEnd()
    functions.push({
      name,
      start,
      end,
      references: new Set(
        identifiers
          .filter(({ position }) => position >= start && position < end)
          .map((identifier) => identifier.name)
      )
    })
  }
  for (const statement of source.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
    if (
      exported &&
      !ts.isTypeAliasDeclaration(statement) &&
      !ts.isInterfaceDeclaration(statement) &&
      statement.name &&
      ts.isIdentifier(statement.name)
    ) {
      explicitExports.add(isDefault ? 'default' : statement.name.text)
    }
    if (
      ts.isImportDeclaration(statement) &&
      targetModule(statement) &&
      statement.importClause &&
      !statement.importClause.isTypeOnly
    ) {
      const target = targetModule(statement)
      const clause = statement.importClause
      if (clause.name) {
        imports.set(clause.name.text, { target, name: 'default' })
      }
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (!element.isTypeOnly) {
            imports.set(element.name.text, {
              target,
              name: (element.propertyName ?? element.name).text
            })
          }
        }
      }
    }
    if (ts.isFunctionDeclaration(statement) && statement.body) {
      const name = statement.name?.text ?? 'default'
      addFunction(name, statement)
      if (exported) {
        exportAs(name, isDefault ? 'default' : name)
      }
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (exported) {
          reserveBinding(declaration.name)
        }
        if (ts.isIdentifier(declaration.name) && isFunctionLike(declaration.initializer)) {
          addFunction(declaration.name.text, declaration)
          if (exported) {
            exportAs(declaration.name.text, declaration.name.text)
          }
        }
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const target = unwrap(statement.expression)
      if (target && ts.isIdentifier(target)) {
        exportAs(target.text, 'default')
      } else if (isFunctionLike(target)) {
        addFunction('default', statement)
        exportAs('default', 'default')
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause) &&
      !statement.moduleSpecifier
    ) {
      for (const element of statement.exportClause.elements) {
        if (!element.isTypeOnly) {
          exportAs((element.propertyName ?? element.name).text, element.name.text)
        }
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      targetModule(statement)
    ) {
      const target = targetModule(statement)
      const names =
        statement.exportClause && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements
              .filter((element) => !element.isTypeOnly)
              .map((element) => [(element.propertyName ?? element.name).text, element.name.text])
          : null
      if (statement.exportClause && ts.isNamespaceExport(statement.exportClause)) {
        explicitExports.add(statement.exportClause.name.text)
      } else {
        reexports.push({ target, names })
        for (const [, name] of names ?? []) {
          explicitExports.add(name)
        }
      }
    }
  }
  for (const [local, exported] of exportNames) {
    for (const name of exported) {
      explicitExports.add(name)
    }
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
