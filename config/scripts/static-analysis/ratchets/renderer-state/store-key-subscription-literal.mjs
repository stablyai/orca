import path from 'node:path'
import ts from 'typescript-api'

const STORE_KEY_HOOK_MODULE = 'src/renderer/src/store/use-app-store-keys'
const APP_STORE_MODULES = new Set(['src/renderer/src/store', 'src/renderer/src/store/index'])

const ASSIGNMENT_OPERATORS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken
])

function unwrap(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function resolveRendererImportTarget(specifier, fileName) {
  const clean = specifier.replace(/\.(?:[cm]?[jt]sx?)$/, '')
  if (clean.startsWith('@/')) {
    return `src/renderer/src/${clean.slice(2)}`
  }
  if (clean.startsWith('./') || clean.startsWith('../')) {
    const dir = path.posix.dirname(fileName.replace(/\\/g, '/'))
    return path.posix.normalize(path.posix.join(dir, clean))
  }
  return null
}

function rootIdentifierName(node) {
  let current = unwrap(node)
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    current = unwrap(current.expression)
  }
  return ts.isIdentifier(current) ? current.text : null
}

function collectBindingPatternNames(pattern, out) {
  if (ts.isIdentifier(pattern)) {
    out.add(pattern.text)
    return
  }
  if (ts.isObjectBindingPattern(pattern) || ts.isArrayBindingPattern(pattern)) {
    for (const element of pattern.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingPatternNames(element.name, out)
      }
    }
  }
}

export function collectVerifiedStoreSubscriptionBindings(sourceFile, fileName) {
  const singleKey = new Set()
  const singleKeyWhen = new Set()
  const multiKey = new Set()
  const multiKeyWhen = new Set()
  const appStore = new Set()
  const localDeclarations = new Set()
  const mutatedLocals = new Set()
  const verifiedSpecifiers = new Set()

  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.importClause ||
      statement.importClause.isTypeOnly
    ) {
      continue
    }
    const target = resolveRendererImportTarget(statement.moduleSpecifier.text, fileName)
    const bindings = statement.importClause.namedBindings
    if (!target || !bindings || !ts.isNamedImports(bindings)) {
      continue
    }
    for (const specifier of bindings.elements) {
      if (specifier.isTypeOnly) {
        continue
      }
      const importedName = specifier.propertyName
        ? specifier.propertyName.text
        : specifier.name.text
      const localName = specifier.name.text
      if (target === STORE_KEY_HOOK_MODULE) {
        if (importedName === 'useAppStoreKey') {
          singleKey.add(localName)
          verifiedSpecifiers.add(specifier)
        } else if (importedName === 'useAppStoreKeyWhen') {
          singleKeyWhen.add(localName)
          verifiedSpecifiers.add(specifier)
        } else if (importedName === 'useAppStoreKeys') {
          multiKey.add(localName)
          verifiedSpecifiers.add(specifier)
        } else if (importedName === 'useAppStoreKeysWhen') {
          multiKeyWhen.add(localName)
          verifiedSpecifiers.add(specifier)
        }
      } else if (APP_STORE_MODULES.has(target) && importedName === 'useAppStore') {
        appStore.add(localName)
        verifiedSpecifiers.add(specifier)
      }
    }
  }

  const walk = (node) => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      collectBindingPatternNames(node.name, localDeclarations)
    } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
      localDeclarations.add(node.name.text)
    } else if (ts.isImportClause(node) && node.name) {
      localDeclarations.add(node.name.text)
    } else if (ts.isNamespaceImport(node)) {
      localDeclarations.add(node.name.text)
    } else if (ts.isImportSpecifier(node) && !verifiedSpecifiers.has(node)) {
      localDeclarations.add(node.name.text)
    } else if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind)) {
      const left = unwrap(node.left)
      if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
        const root = rootIdentifierName(left)
        if (root) {
          mutatedLocals.add(root)
        }
      }
    } else if (ts.isDeleteExpression(node)) {
      const root = rootIdentifierName(node.expression)
      if (root) {
        mutatedLocals.add(root)
      }
    }
    ts.forEachChild(node, walk)
  }
  walk(sourceFile)

  for (const name of localDeclarations) {
    singleKey.delete(name)
    singleKeyWhen.delete(name)
    multiKey.delete(name)
    multiKeyWhen.delete(name)
    appStore.delete(name)
  }

  return { singleKey, singleKeyWhen, multiKey, multiKeyWhen, appStore, mutatedLocals }
}

function isCallResultOrSelectorMutated(call, bindings) {
  let current = call
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent) ||
    ts.isNonNullExpression(current.parent) ||
    (ts.isPropertyAccessExpression(current.parent) && current.parent.expression === current) ||
    (ts.isElementAccessExpression(current.parent) && current.parent.expression === current)
  ) {
    current = current.parent
  }
  if (
    ts.isDeleteExpression(current.parent) ||
    (ts.isBinaryExpression(current.parent) &&
      ASSIGNMENT_OPERATORS.has(current.parent.operatorToken.kind) &&
      current.parent.left === current)
  ) {
    return true
  }
  if (
    ts.isBinaryExpression(current.parent) &&
    ASSIGNMENT_OPERATORS.has(current.parent.operatorToken.kind) &&
    current.parent.right === current
  ) {
    const lhsRoot = rootIdentifierName(current.parent.left)
    if (lhsRoot && bindings.mutatedLocals.has(lhsRoot)) {
      return true
    }
  }
  if (ts.isVariableDeclaration(current.parent) && current.parent.initializer === current) {
    const names = new Set()
    collectBindingPatternNames(current.parent.name, names)
    for (const name of names) {
      if (bindings.mutatedLocals.has(name)) {
        return true
      }
    }
  }
  for (const arg of call.arguments) {
    const unwrapped = unwrap(arg)
    if (ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped)) {
      const paramNames = new Set()
      for (const param of unwrapped.parameters) {
        collectBindingPatternNames(param.name, paramNames)
      }
      for (const name of paramNames) {
        if (bindings.mutatedLocals.has(name)) {
          return true
        }
      }
    }
  }
  return false
}

function isSingleKeySubscriptionCall(call, argNode, bindings) {
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    isCallResultOrSelectorMutated(call, bindings)
  ) {
    return false
  }
  const callee = unwrap(call.expression)
  return (
    ts.isIdentifier(callee) &&
    ((bindings.singleKey.has(callee.text) &&
      call.arguments.length >= 2 &&
      call.arguments[0] === argNode) ||
      (bindings.singleKeyWhen.has(callee.text) && call.arguments[1] === argNode))
  )
}

function isMultiKeySubscriptionCall(call, argNode, bindings) {
  if (
    !ts.isCallExpression(call) ||
    call.questionDotToken ||
    isCallResultOrSelectorMutated(call, bindings)
  ) {
    return false
  }
  const callee = unwrap(call.expression)
  if (ts.isIdentifier(callee)) {
    return (
      (bindings.multiKey.has(callee.text) && call.arguments[0] === argNode) ||
      (bindings.multiKeyWhen.has(callee.text) && call.arguments[1] === argNode)
    )
  }
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) {
    return false
  }
  const receiver = unwrap(callee.expression)
  return (
    ts.isIdentifier(receiver) &&
    bindings.appStore.has(receiver.text) &&
    callee.name.text === 'subscribeKeys' &&
    call.arguments[0] === argNode
  )
}

/** Whether every runtime use of a non-exported `const FOO = [...] as const` key tuple is as a read-only store-key subscription argument. */
function isConstUsedOnlyForStoreKeySubscriptions(sourceFile, declaration, bindings) {
  if (!ts.isIdentifier(declaration.name) || (declaration.parent.flags & ts.NodeFlags.Const) === 0) {
    return false
  }
  const statement = declaration.parent.parent
  if (
    ts.isVariableStatement(statement) &&
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  ) {
    return false
  }
  const targetName = declaration.name.text
  let subscriptionUses = 0
  let escaped = false
  const walk = (node) => {
    if (escaped) {
      return
    }
    if (ts.isIdentifier(node) && node.text === targetName && node !== declaration.name) {
      const parent = node.parent
      // Property names (`obj.FOO`, `{ FOO: 1 }`) and pure `typeof FOO` type queries are not runtime reads of the tuple.
      if (
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        ts.isTypeQueryNode(parent)
      ) {
        return
      }
      if (ts.isCallExpression(parent) && isMultiKeySubscriptionCall(parent, node, bindings)) {
        subscriptionUses += 1
        return
      }
      escaped = true
      return
    }
    ts.forEachChild(node, walk)
  }
  walk(sourceFile)
  return !escaped && subscriptionUses > 0
}

/** Key literals passed exclusively to verified `subscribeKeys` / `useAppStoreKey(s)[When]` imports name read subscriptions, not writes. */
export function isStoreKeySubscriptionLiteral(literal, sourceFile, bindings) {
  if (
    ts.isCallExpression(literal.parent) &&
    isSingleKeySubscriptionCall(literal.parent, literal, bindings)
  ) {
    return true
  }
  if (!ts.isArrayLiteralExpression(literal.parent)) {
    return false
  }
  let listNode = literal.parent
  while (
    ts.isAsExpression(listNode.parent) ||
    ts.isSatisfiesExpression(listNode.parent) ||
    ts.isParenthesizedExpression(listNode.parent)
  ) {
    listNode = listNode.parent
  }
  if (
    ts.isCallExpression(listNode.parent) &&
    isMultiKeySubscriptionCall(listNode.parent, listNode, bindings)
  ) {
    return true
  }
  return (
    ts.isVariableDeclaration(listNode.parent) &&
    listNode.parent.initializer === listNode &&
    isConstUsedOnlyForStoreKeySubscriptions(sourceFile, listNode.parent, bindings)
  )
}
