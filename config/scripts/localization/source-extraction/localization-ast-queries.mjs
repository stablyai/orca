// TypeScript AST reads the localization audits share: property names, call names, enclosing keys.
import ts from 'typescript-api'

// Only comparison operands are non-copy; rejecting all non-+ operators hides guarded JSX and ?? fallback strings.
export const COPY_PRESERVING_BINARY_OPERATORS = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken
])

export function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) {
    return name.expression.text
  }
  return undefined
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

export function nearestObjectPropertyName(node) {
  let current = node.parent
  while (current) {
    if (ts.isPropertyAssignment(current) || ts.isShorthandPropertyAssignment(current)) {
      return propertyNameText(current.name)
    }
    if (ts.isObjectLiteralExpression(current) || ts.isArrayLiteralExpression(current)) {
      current = current.parent
      continue
    }
    return undefined
  }
  return undefined
}

export function hasAncestorObjectPropertyName(node, names) {
  let current = node.parent
  while (current) {
    if (
      (ts.isPropertyAssignment(current) || ts.isShorthandPropertyAssignment(current)) &&
      names.has(propertyNameText(current.name) ?? '')
    ) {
      return true
    }
    current = current.parent
  }
  return false
}

export function isDeferredScopeBoundary(current, child) {
  return (
    (ts.isParameter(current) && !ts.isDecorator(child)) ||
    (ts.isFunctionLike(current) && current.body === child)
  )
}

export function findAncestor(node, predicate, shouldStop) {
  let child = node
  let current = node.parent
  while (current) {
    if (shouldStop?.(current, child)) {
      return undefined
    }
    if (predicate(current, child)) {
      return current
    }
    child = current
    current = current.parent
  }
  return undefined
}

export function nearestAncestorObjectPropertyName(node, stopAt) {
  let current = node.parent
  while (current && current !== stopAt) {
    if (ts.isPropertyAssignment(current) || ts.isShorthandPropertyAssignment(current)) {
      return propertyNameText(current.name)
    }
    current = current.parent
  }
  return undefined
}

export function isInsideConditionalConditionOrElementKey(node, isVisibleCall = () => false) {
  return Boolean(
    findAncestor(
      node,
      (current, child) =>
        (ts.isElementAccessExpression(current) && current.argumentExpression === child) ||
        (ts.isConditionalExpression(current) && current.condition === child),
      (current, child) =>
        isDeferredScopeBoundary(current, child) ||
        (ts.isCallExpression(current) && current.expression !== child && isVisibleCall(current))
    )
  )
}

/** The key and fallback of a searchKeywords([[key, fallback, options?]]) term. */
export function isSearchKeywordTupleText(node) {
  const tuple = node.parent
  const terms = tuple?.parent
  return (
    ts.isArrayLiteralExpression(tuple) &&
    tuple.elements.indexOf(node) < 2 &&
    ts.isArrayLiteralExpression(terms) &&
    ts.isCallExpression(terms.parent) &&
    expressionNameText(terms.parent.expression) === 'searchKeywords'
  )
}
