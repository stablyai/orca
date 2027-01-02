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

const isMemberAccess = (node) =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)

/** Adds what an import of a SQLite module calls its types and constructors here. */
function addImportedNames(node, { types, constructors, callableConstructors }) {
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

/** The SQLite module a variable gets from require() or process.getBuiltinModule(), if any. */
function requiredSqliteModule(node, source) {
  const call = ts.isVariableDeclaration(node) ? node.initializer : undefined
  if (
    !call ||
    !ts.isCallExpression(call) ||
    !['require', 'process.getBuiltinModule'].includes(unwrap(call.expression)?.getText(source))
  ) {
    return undefined
  }
  const [specifier] = call.arguments
  return specifier && ts.isStringLiteral(specifier) && SQLITE_MODULE.test(specifier.text)
    ? specifier.text
    : undefined
}

function addRequiredNames(node, module, source, { types, constructors, callableConstructors }) {
  if (ts.isIdentifier(node.name)) {
    types.add(node.name.text)
    constructors.add(node.name.text)
    if (module === 'better-sqlite3') {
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

/** Everything one pass over the file finds: the module's names, and the declarations and calls to judge by them. */
function collectSyntax(source) {
  const names = { types: new Set(), constructors: new Set(), callableConstructors: new Set() }
  const declarations = []
  const calls = []
  function visit(node) {
    if (ts.isImportDeclaration(node) && SQLITE_MODULE.test(node.moduleSpecifier.text)) {
      addImportedNames(node, names)
    }
    const module = requiredSqliteModule(node, source)
    if (module) {
      addRequiredNames(node, module, source, names)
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
  return { names, declarations, calls }
}

/** Tells which expressions are connections or statements; `follow` must see the declarations first. */
function createConnectionReader(source, { types, constructors, callableConstructors }, receivers) {
  // `const insertMany = db.transaction(fn)`: each insertMany() call runs BEGIN/COMMIT; its result is not a database.
  const transactionCalls = new Set()
  const key = (node) => unwrap(node)?.getText(source)

  const isConstructor = (node) =>
    constructors.has(key(node)) ||
    (isMemberAccess(node) &&
      types.has(key(node.expression)) &&
      propertyName(node) === 'DatabaseSync')

  const isSqliteType = (node) => {
    if (!node) {
      return false
    }
    if (ts.isUnionTypeNode(node)) {
      return node.types.some(isSqliteType)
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

  const isInstance = (wrapped) => {
    const node = unwrap(wrapped)
    if (!node) {
      return false
    }
    if (receivers.has(key(node))) {
      return true
    }
    if (isMemberAccess(node)) {
      return propertyName(node) === CONNECTION_MEMBER
    }
    if (ts.isNewExpression(node)) {
      return isConstructor(node.expression)
    }
    if (!ts.isCallExpression(node)) {
      return false
    }
    return (
      callableConstructors.has(key(node.expression)) ||
      (isMemberAccess(node.expression) &&
        propertyName(node.expression) === 'prepare' &&
        isInstance(node.expression.expression))
    )
  }

  const isTransactionWrapper = (wrapped) => {
    const node = unwrap(wrapped)
    return (
      !!node &&
      ts.isCallExpression(node) &&
      isMemberAccess(node.expression) &&
      propertyName(node.expression) === 'transaction' &&
      isInstance(node.expression.expression)
    )
  }

  const isConnectionBinding = (node) =>
    ts.isBindingElement(node) &&
    (node.propertyName ?? node.name).getText(source) === CONNECTION_MEMBER

  // Returns whether the declaration told us anything new.
  const learn = (node) => {
    if (!ts.isIdentifier(node.name)) {
      return false
    }
    const name = node.name.text
    if (
      ts.isVariableDeclaration(node) &&
      !transactionCalls.has(name) &&
      isTransactionWrapper(node.initializer)
    ) {
      transactionCalls.add(name)
      return true
    }
    if (!(isConnectionBinding(node) || isSqliteType(node.type) || isInstance(node.initializer))) {
      return false
    }
    const names = [ts.isPropertyDeclaration(node) ? `this.${name}` : name]
    if (ts.isParameter(node) && ts.isParameterPropertyDeclaration(node, node.parent)) {
      names.push(`this.${name}`)
    }
    const added = names.filter((entry) => !receivers.has(entry))
    for (const entry of added) {
      receivers.add(entry)
    }
    return added.length > 0
  }

  return {
    // A connection can be named before the declaration it comes from, so repeat until nothing is new.
    follow(declarations) {
      for (let changed = true; changed;) {
        changed = false
        for (const node of declarations) {
          changed = learn(node) || changed
        }
      }
    },
    runsSql(node) {
      const target = unwrap(node.expression)
      if (ts.isNewExpression(node)) {
        return isConstructor(target)
      }
      if (
        callableConstructors.has(key(target)) ||
        transactionCalls.has(key(target)) ||
        isTransactionWrapper(target)
      ) {
        return true
      }
      if (!isMemberAccess(target)) {
        return false
      }
      const method = propertyName(target)
      return (
        (TRANSACTION_MODES.has(method) && transactionCalls.has(key(target.expression))) ||
        (METHODS.has(method) && isInstance(target.expression))
      )
    }
  }
}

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
  const { names, declarations, calls } = collectSyntax(source)
  const receivers = new Set(file.endsWith('/sqlite/sync-database.ts') ? ['this'] : [])
  const connections = createConnectionReader(source, names, receivers)
  connections.follow(declarations)
  return calls.filter(connections.runsSql).map((node) => node.getStart(source))
}
