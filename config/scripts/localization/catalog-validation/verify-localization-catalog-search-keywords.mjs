import path from 'node:path'
import { getTypeScript } from '../../tool-invocation/typescript-api.mjs'

const SEARCH_KEYWORDS_FUNCTION = 'searchKeywords'

function normalizePath(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/')
}

export function expressionNameText(node) {
  const ts = getTypeScript()
  if (ts.isIdentifier(node)) {
    return node.text
  }
  if (ts.isPropertyAccessExpression(node)) {
    return `${expressionNameText(node.expression) ?? ''}.${node.name.text}`.replace(/^\./, '')
  }
  return undefined
}

function unwrapExpression(node) {
  const ts = getTypeScript()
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

/** Local names `searchKeywords` goes by in one file, including renamed imports. */
export function createSearchKeywordNames() {
  return new Set([SEARCH_KEYWORDS_FUNCTION])
}

export function recordSearchKeywordImport(node, names) {
  const ts = getTypeScript()
  if (ts.isImportSpecifier(node) && node.propertyName?.text === SEARCH_KEYWORDS_FUNCTION) {
    names.add(node.name.text)
  }
}

/** The [key, fallback, options?] tuples written inline in a searchKeywords() call. */
export function collectSearchKeywordTuples(call, names, root, filePath, sourceFile) {
  const ts = getTypeScript()
  if (!names.has(expressionNameText(call.expression)?.split('.').at(-1))) {
    return []
  }
  const terms = unwrapExpression(call.arguments[0])
  if (!terms || !ts.isArrayLiteralExpression(terms)) {
    return []
  }
  return terms.elements.flatMap((term) => {
    const tuple = unwrapExpression(term)
    if (!ts.isArrayLiteralExpression(tuple)) {
      return []
    }
    const [key, fallback] = tuple.elements
    if (!key || !ts.isStringLiteralLike(key)) {
      return []
    }
    const position = sourceFile.getLineAndCharacterOfPosition(key.getStart(sourceFile))
    return [
      {
        filePath: normalizePath(root, filePath),
        line: position.line + 1,
        column: position.character + 1,
        key: key.text,
        fallback: fallback && ts.isStringLiteralLike(fallback) ? fallback.text : undefined
      }
    ]
  })
}

export function collectSearchKeywordReferences(filePath, sourceText, root = process.cwd()) {
  if (!sourceText.includes(SEARCH_KEYWORDS_FUNCTION)) {
    return []
  }
  const ts = getTypeScript()
  const sourceKind =
    filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    sourceKind
  )
  const names = createSearchKeywordNames()
  const references = []

  function visit(node) {
    recordSearchKeywordImport(node, names)
    if (ts.isCallExpression(node)) {
      references.push(...collectSearchKeywordTuples(node, names, root, filePath, sourceFile))
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return references
}
