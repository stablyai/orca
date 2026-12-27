import ts from 'typescript-api'
import { propertyName, unwrap } from '../module-requests/static-module-specifiers.mjs'

// pragma() and transaction() run SQL too: a durability pragma or BEGIN/COMMIT blocks like any statement.
const TRANSACTION_MODES = new Set(['immediate', 'deferred', 'exclusive'])
const METHODS = new Set([
  'prepare',
  'run',
  'get',
  'all',
  'iterate',
  'exec',
  'pragma',
  'transaction'
])
const SQLITE_MODULE =
  /^(?:node:sqlite|better-sqlite3)$|(?:^|\/)(?:sync-database|sqlite-statement)(?:\.[cm]?[jt]s)?$/

// A member of this name is a connection wherever it appears, so holders (OrchestrationDb.db) need no type lookup.
const CONNECTION_MEMBER = 'db'

// Local syntax only: imported SQLite types, typed receivers, `.db` members, constructors and prepare() results.
/** Start offsets of each synchronous SQLite call. */
export function collectSqliteCallSites(
  file,
  contents,
  source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
) {
  if (source.parseDiagnostics.length) {
    throw new Error(`Cannot parse ${file}; SQLite ratchet must not skip it.`)
  }
  const types = new Set()
  const constructors = new Set()
  const callableConstructors = new Set()
  const receivers = new Set(file.endsWith('/sqlite/sync-database.ts') ? ['this'] : [])
  const declarations = []
  const calls = []
  const key = (node) => unwrap(node)?.getText(source)
  function constructor(node) {
    const text = key(node)
    return (
      constructors.has(text) ||
      ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        types.has(key(node.expression)) &&
        propertyName(node) === 'DatabaseSync')
    )
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) && SQLITE_MODULE.test(node.moduleSpecifier.text)) {
      const clause = node.importClause
      if (clause?.name) {
        types.add(clause.name.text)
        if (!clause.isTypeOnly) {
          constructors.add(clause.name.text)
          if (node.moduleSpecifier.text === 'better-sqlite3') {
            callableConstructors.add(clause.name.text)
          }
        }
      }
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named)) {
        types.add(named.name.text)
      }
      for (const element of named && ts.isNamedImports(named) ? named.elements : []) {
        if (
          ['DatabaseSync', 'StatementSync', 'SqliteStatement'].includes(
            (element.propertyName ?? element.name).text
          )
        ) {
          types.add(element.name.text)
          if (!clause.isTypeOnly && !element.isTypeOnly) {
            constructors.add(element.name.text)
          }
        }
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ['require', 'process.getBuiltinModule'].includes(key(node.initializer.expression)) &&
      node.initializer.arguments[0] &&
      ts.isStringLiteral(node.initializer.arguments[0]) &&
      SQLITE_MODULE.test(node.initializer.arguments[0].text)
    ) {
      if (ts.isIdentifier(node.name)) {
        types.add(node.name.text)
        constructors.add(node.name.text)
        if (node.initializer.arguments[0].text === 'better-sqlite3') {
          callableConstructors.add(node.name.text)
        }
      } else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (
            (element.propertyName ?? element.name).getText(source) === 'DatabaseSync' &&
            ts.isIdentifier(element.name)
          ) {
            types.add(element.name.text)
            constructors.add(element.name.text)
          }
        }
      }
    }
    if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isBindingElement(node)
    ) {
      declarations.push(node)
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      calls.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const sqliteType = (node) => {
    if (!node) {
      return false
    }
    if (ts.isUnionTypeNode(node)) {
      return node.types.some(sqliteType)
    }
    if (ts.isIndexedAccessTypeNode(node)) {
      return (
        ts.isLiteralTypeNode(node.indexType) && node.indexType.literal.text === CONNECTION_MEMBER
      )
    }
    if (!ts.isTypeReferenceNode(node)) {
      return false
    }
    const name = node.typeName.getText(source)
    return (
      types.has(name.split('.')[0]) &&
      (!name.includes('.') || /\.(Database|Statement|DatabaseSync|StatementSync)$/.test(name))
    )
  }
  function instance(node) {
    node = unwrap(node)
    if (!node) {
      return false
    }
    if (receivers.has(key(node))) {
      return true
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      return propertyName(node) === CONNECTION_MEMBER
    }
    if (ts.isNewExpression(node)) {
      return constructor(node.expression)
    }
    if (ts.isCallExpression(node) && callableConstructors.has(key(node.expression))) {
      return true
    }
    if (
      ts.isCallExpression(node) &&
      (ts.isPropertyAccessExpression(node.expression) ||
        ts.isElementAccessExpression(node.expression))
    ) {
      return propertyName(node.expression) === 'prepare' && instance(node.expression.expression)
    }
    return false
  }
  const connectionBinding = (node) =>
    ts.isBindingElement(node) &&
    (node.propertyName ?? node.name).getText(source) === CONNECTION_MEMBER
  // `const insertMany = db.transaction(fn)`: each insertMany() call runs BEGIN/COMMIT; its result is not a database.
  const transactionCalls = new Set()
  const transactionWrapper = (node) => {
    node = unwrap(node)
    return (
      !!node &&
      ts.isCallExpression(node) &&
      (ts.isPropertyAccessExpression(node.expression) ||
        ts.isElementAccessExpression(node.expression)) &&
      propertyName(node.expression) === 'transaction' &&
      instance(node.expression.expression)
    )
  }
  for (let changed = true; changed;) {
    changed = false
    for (const node of declarations) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        !transactionCalls.has(node.name.text) &&
        transactionWrapper(node.initializer)
      ) {
        transactionCalls.add(node.name.text)
        changed = true
        continue
      }
      if (
        !ts.isIdentifier(node.name) ||
        !(connectionBinding(node) || sqliteType(node.type) || instance(node.initializer))
      ) {
        continue
      }
      const names = [ts.isPropertyDeclaration(node) ? `this.${node.name.text}` : node.name.text]
      if (ts.isParameter(node) && ts.isParameterPropertyDeclaration(node, node.parent)) {
        names.push(`this.${node.name.text}`)
      }
      for (const name of names) {
        if (!receivers.has(name)) {
          receivers.add(name)
          changed = true
        }
      }
    }
  }
  return calls
    .filter((node) => {
      const target = unwrap(node.expression)
      if (ts.isNewExpression(node)) {
        return constructor(target)
      }
      if (
        callableConstructors.has(key(target)) ||
        transactionCalls.has(key(target)) ||
        transactionWrapper(target)
      ) {
        return true
      }
      if (
        (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
        TRANSACTION_MODES.has(propertyName(target)) &&
        transactionCalls.has(key(target.expression))
      ) {
        return true
      }
      return (
        (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
        METHODS.has(propertyName(target)) &&
        instance(target.expression)
      )
    })
    .map((node) => node.getStart(source))
}
