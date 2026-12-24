import path from 'node:path'

// TypeScript 7 is a native CLI; AST consumers still need the legacy JavaScript API.
import ts from 'typescript-api'

export const SEARCH_KEYWORD_TRANSLATOR_FACTORY = 'searchKeywordTranslator'
export const SEARCH_KEYWORD_TRANSLATOR_BINDING = 'translateSearchKeyword'
export const SEARCH_KEYWORDS_FUNCTION = 'searchKeywords'

function normalizePath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/')
}

export function expressionNameText(node) {
  if (ts.isIdentifier(node)) {
    return node.text
  }
  if (ts.isPropertyAccessExpression(node)) {
    return `${expressionNameText(node.expression) ?? ''}.${node.name.text}`.replace(/^\./, '')
  }
  return undefined
}

function getObjectPropertyName(property) {
  if (!ts.isPropertyAssignment(property)) {
    return undefined
  }
  if (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) {
    return property.name.text
  }
  return undefined
}

function unwrapExpression(node) {
  let current = node
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current))
  ) {
    current = current.expression
  }
  return current
}

function findSearchKeywordTranslatorAlias(node, sourceFile) {
  let expr = node
  while (
    expr.parent &&
    (ts.isParenthesizedExpression(expr.parent) ||
      ts.isAsExpression(expr.parent) ||
      ts.isSatisfiesExpression(expr.parent)) &&
    expr.parent.expression === expr
  ) {
    expr = expr.parent
  }
  const parent = expr.parent
  if (
    parent &&
    ts.isVariableDeclaration(parent) &&
    parent.initializer === expr &&
    ts.isIdentifier(parent.name)
  ) {
    return parent.name.text === SEARCH_KEYWORD_TRANSLATOR_BINDING ? undefined : parent.name.text
  }
  if (
    parent &&
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === expr
  ) {
    if (ts.isIdentifier(parent.left) && parent.left.text === SEARCH_KEYWORD_TRANSLATOR_BINDING) {
      return undefined
    }
    return parent.left.getText(sourceFile)
  }
  return '<unbound>'
}

export function createSearchKeywordImportTracker() {
  return {
    translatorFactories: new Set([SEARCH_KEYWORD_TRANSLATOR_FACTORY]),
    searchKeywordsFunctions: new Set([SEARCH_KEYWORDS_FUNCTION])
  }
}

export function recordSearchKeywordImport(node, tracker) {
  if (!ts.isImportSpecifier(node) || !node.propertyName) {
    return
  }
  if (node.propertyName.text === SEARCH_KEYWORD_TRANSLATOR_FACTORY) {
    tracker.translatorFactories.add(node.name.text)
  } else if (node.propertyName.text === SEARCH_KEYWORDS_FUNCTION) {
    tracker.searchKeywordsFunctions.add(node.name.text)
  }
}

export function collectSearchKeywordFromCall(
  node,
  functionName,
  tracker,
  root,
  filePath,
  sourceFile,
  { translatorAliases, keywordSpecs }
) {
  if (!functionName) {
    return false
  }
  if (tracker.translatorFactories.has(functionName)) {
    const alias = findSearchKeywordTranslatorAlias(node, sourceFile)
    if (alias !== undefined) {
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
      translatorAliases.push({
        filePath: normalizePath(root, filePath),
        line: position.line + 1,
        column: position.character + 1,
        actualName: alias
      })
    }
    return true
  }
  if (!tracker.searchKeywordsFunctions.has(functionName)) {
    return false
  }
  const firstArg = unwrapExpression(node.arguments[0])
  if (!firstArg || !ts.isArrayLiteralExpression(firstArg)) {
    return true
  }
  for (const rawElement of firstArg.elements) {
    const element = unwrapExpression(rawElement)
    if (!element || !ts.isObjectLiteralExpression(element)) {
      continue
    }
    let keyNode
    let fallback
    for (const property of element.properties) {
      const propertyName = getObjectPropertyName(property)
      if (propertyName === 'key' && ts.isStringLiteralLike(property.initializer)) {
        keyNode = property.initializer
      } else if (propertyName === 'fallback' && ts.isStringLiteralLike(property.initializer)) {
        fallback = property.initializer.text
      }
    }
    if (keyNode) {
      const position = sourceFile.getLineAndCharacterOfPosition(keyNode.getStart(sourceFile))
      keywordSpecs.push({
        filePath: normalizePath(root, filePath),
        line: position.line + 1,
        column: position.character + 1,
        key: keyNode.text,
        fallback
      })
    }
  }
  return true
}

export function collectSearchKeywordDiagnostics(filePath, sourceText, root = process.cwd()) {
  if (
    !sourceText.includes(SEARCH_KEYWORD_TRANSLATOR_FACTORY) &&
    !sourceText.includes(SEARCH_KEYWORDS_FUNCTION)
  ) {
    return { translatorAliases: [], keywordSpecs: [] }
  }
  const sourceKind =
    filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    sourceKind
  )
  const tracker = createSearchKeywordImportTracker()
  const diagnostics = { translatorAliases: [], keywordSpecs: [] }

  function visit(node) {
    recordSearchKeywordImport(node, tracker)
    if (ts.isCallExpression(node)) {
      const functionName = expressionNameText(node.expression)?.split('.').at(-1)
      collectSearchKeywordFromCall(
        node,
        functionName,
        tracker,
        root,
        filePath,
        sourceFile,
        diagnostics
      )
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return diagnostics
}

export function formatSearchKeywordTranslatorAliases(aliases) {
  return aliases
    .map(
      (alias) =>
        `${alias.filePath}:${alias.line}:${alias.column} bound to ${alias.actualName} (must be assigned to \`${SEARCH_KEYWORD_TRANSLATOR_BINDING}\`)`
    )
    .join('\n')
}

export function reportSearchKeywordTranslatorAliases(aliases) {
  if (aliases.length === 0) {
    return false
  }
  console.error(
    `\`${SEARCH_KEYWORD_TRANSLATOR_FACTORY}(...)\` must be assigned to \`${SEARCH_KEYWORD_TRANSLATOR_BINDING}\` so catalog extraction sees its keys.`
  )
  console.error('')
  console.error(formatSearchKeywordTranslatorAliases(aliases))
  return true
}
