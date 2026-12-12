import { unwrapExpression } from './app-store-key-hooks-rules.mjs'

const ALLOCATING_METHODS = new Set([
  'filter',
  'flat',
  'flatMap',
  'map',
  'toReversed',
  'toSorted',
  'toSpliced',
  'with'
])
const ALLOCATING_OBJECT_STATICS = new Set([
  'assign',
  'create',
  'entries',
  'fromEntries',
  'keys',
  'values'
])
const ELEMENT_PRESERVING_ARRAY_METHODS = new Set([
  'concat',
  'filter',
  'slice',
  'toReversed',
  'toSorted',
  'toSpliced'
])

function identifierName(node) {
  return node?.type === 'Identifier' ? node.name : null
}

function propertyName(node) {
  if (node?.type !== 'MemberExpression') {
    return null
  }
  if (!node.computed) {
    return identifierName(node.property)
  }
  return node.property?.type === 'Literal' && typeof node.property.value === 'string'
    ? node.property.value
    : null
}

export function resolveSelectorLocalConst(id, selector, state, variableFor) {
  if (!selector || id?.type !== 'Identifier') {
    return null
  }
  const variable = variableFor(id, state)
  if (!variable || variable.defs.length !== 1) {
    return null
  }
  const def = variable.defs[0]
  if (
    def.type !== 'Variable' ||
    def.node.id?.type !== 'Identifier' ||
    def.node.parent?.kind !== 'const' ||
    !def.node.init
  ) {
    return null
  }
  for (let parent = def.node.parent; parent; parent = parent.parent) {
    if (parent === selector) {
      return def.node.init
    }
  }
  return null
}

// Inline selectors flag ANY allocating branch; delegated helpers require EVERY branch so cache.get(k) ?? build(state) remains valid.
export function allocates(rawExpression, everyBranch, selector, state, helpers, seen = new Set()) {
  const expression = unwrapExpression(rawExpression)
  if (!expression || seen.has(expression)) {
    return false
  }
  if (expression.type === 'Identifier' && selector && state) {
    const init = resolveSelectorLocalConst(expression, selector, state, helpers.variableFor)
    if (init) {
      seen.add(expression)
      return allocates(init, everyBranch, selector, state, helpers, seen)
    }
  }
  const branches =
    expression.type === 'ConditionalExpression'
      ? [expression.consequent, expression.alternate]
      : expression.type === 'LogicalExpression'
        ? [expression.left, expression.right]
        : null
  if (branches) {
    return everyBranch
      ? branches.every((branch) => allocates(branch, true, selector, state, helpers, new Set(seen)))
      : branches.some((branch) => allocates(branch, false, selector, state, helpers, new Set(seen)))
  }
  if (
    expression.type === 'ArrayExpression' ||
    expression.type === 'ObjectExpression' ||
    expression.type === 'NewExpression'
  ) {
    return true
  }
  if (expression.type !== 'CallExpression') {
    return false
  }
  const callee = unwrapExpression(expression.callee)
  const method = propertyName(callee)
  return (
    ALLOCATING_METHODS.has(method) ||
    (identifierName(unwrapExpression(callee?.object)) === 'Object' &&
      ALLOCATING_OBJECT_STATICS.has(method))
  )
}

// Inspect one delegated module helper hop to catch hidden allocations; leave unresolved helpers alone.
export function expandThroughNamedHelper(rawExpression, state, helpers) {
  const expression = unwrapExpression(rawExpression)
  const callee = expression?.type === 'CallExpression' ? unwrapExpression(expression.callee) : null
  const helper = callee?.type === 'Identifier' ? helpers.resolveSelector(callee, state) : undefined
  const returned = helper ? helpers.returnedExpressions(helper) : []
  return returned.length > 0 &&
    returned.every((entry) => allocates(entry, true, helper, state, helpers))
    ? returned
    : [expression]
}

/** Unwrap one flatMap array level when returning an array; non-array returns survive flatMap as direct elements. */
function flatMapElementValues(rawExpr, selector, state, helpers, seen) {
  const expr = unwrapExpression(rawExpr)
  if (!expr || seen.has(expr)) {
    return []
  }
  if (expr.type === 'ConditionalExpression') {
    return [
      ...flatMapElementValues(expr.consequent, selector, state, helpers, seen),
      ...flatMapElementValues(expr.alternate, selector, state, helpers, seen)
    ]
  }
  if (expr.type === 'LogicalExpression') {
    return [
      ...flatMapElementValues(expr.left, selector, state, helpers, seen),
      ...flatMapElementValues(expr.right, selector, state, helpers, seen)
    ]
  }
  if (expr.type === 'ArrayExpression') {
    return expr.elements.filter(Boolean)
  }
  if (expr.type === 'Identifier') {
    const init = resolveSelectorLocalConst(expr, selector, state, helpers.variableFor)
    if (init) {
      seen.add(expr)
      return flatMapElementValues(init, selector, state, helpers, seen)
    }
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee)
    const method = propertyName(callee)
    if (method === 'map' || method === 'flatMap' || ELEMENT_PRESERVING_ARRAY_METHODS.has(method)) {
      return nestedFreshValues(expr, selector, state, helpers, seen)
    }
    if (callee?.type === 'Identifier') {
      const helper = helpers.resolveSelector(callee, state)
      if (helper) {
        if (seen.has(helper)) {
          return []
        }
        seen.add(helper)
        return helpers
          .returnedExpressions(helper)
          .flatMap((ret) => flatMapElementValues(ret, helper, state, helpers, seen))
      }
    }
  }
  return [expr]
}

/** useShallow compares one level deep, so a fresh reference nested inside its result never matches. */
export function nestedFreshValues(rawExpression, selector, state, helpers, seen = new Set()) {
  const expression = unwrapExpression(rawExpression)
  if (!expression || seen.has(expression)) {
    return []
  }
  seen.add(expression)
  if (expression.type === 'Identifier') {
    const init = resolveSelectorLocalConst(expression, selector, state, helpers.variableFor)
    return init ? nestedFreshValues(init, selector, state, helpers, seen) : []
  }
  if (expression.type === 'ConditionalExpression') {
    return [
      ...nestedFreshValues(expression.consequent, selector, state, helpers, seen),
      ...nestedFreshValues(expression.alternate, selector, state, helpers, seen)
    ]
  }
  if (expression.type === 'LogicalExpression') {
    return [
      ...nestedFreshValues(expression.left, selector, state, helpers, seen),
      ...nestedFreshValues(expression.right, selector, state, helpers, seen)
    ]
  }
  if (expression.type === 'ObjectExpression') {
    return expression.properties
      .map((property) => (property.type === 'Property' ? property.value : null))
      .filter(Boolean)
  }
  if (expression.type === 'ArrayExpression') {
    return expression.elements.filter(Boolean)
  }
  if (expression.type === 'CallExpression') {
    const callee = unwrapExpression(expression.callee)
    const method = propertyName(callee)
    if (identifierName(unwrapExpression(callee?.object)) === 'Object' && method === 'entries') {
      // Object.entries allocates a fresh [key, value] tuple per entry, defeating 1-level shallow equality.
      return [expression]
    }
    if (ELEMENT_PRESERVING_ARRAY_METHODS.has(method)) {
      return nestedFreshValues(callee?.object, selector, state, helpers, seen)
    }
    if (method === 'map' || method === 'flatMap') {
      const mapper = helpers.resolveSelector(expression.arguments[0], state)
      if (mapper && !seen.has(mapper)) {
        seen.add(mapper)
        const mapped = helpers.returnedExpressions(mapper)
        return method === 'flatMap'
          ? mapped.flatMap((expr) => flatMapElementValues(expr, mapper, state, helpers, seen))
          : mapped
      }
    }
  }
  return []
}
