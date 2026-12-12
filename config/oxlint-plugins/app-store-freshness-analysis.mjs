import { unwrapExpression } from './app-store-key-hooks-rules.mjs'

const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
])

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
  'reverse',
  'slice',
  'sort',
  'toReversed',
  'toSorted',
  'toSpliced'
])
const ARRAY_CHAIN_PASSTHROUGH_METHODS = new Set([
  'concat',
  'copyWithin',
  'fill',
  'reverse',
  'slice',
  'sort'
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

export function writesOuterCache(selector, state, variableFor) {
  if (!selector || selector.body?.type !== 'BlockStatement') {
    return false
  }
  const isLocal = (id) => {
    const defNode = variableFor(id, state)?.defs[0]?.node
    for (let parent = defNode; parent; parent = parent.parent) {
      if (parent === selector) {
        return true
      }
    }
    return false
  }
  const rootId = (node) => {
    let cur = unwrapExpression(node)
    while (cur?.type === 'MemberExpression') {
      cur = unwrapExpression(cur.object)
    }
    return cur?.type === 'Identifier' ? cur : null
  }
  let found = false
  const visit = (node) => {
    if (found || !node || typeof node !== 'object') {
      return
    }
    if (node !== selector.body && FUNCTION_NODES.has(node.type)) {
      return
    }
    if (node.type === 'AssignmentExpression') {
      const root = rootId(node.left)
      if (root && !isLocal(root)) {
        found = true
        return
      }
    }
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      !node.callee.computed &&
      identifierName(node.callee.property) === 'set'
    ) {
      const root = rootId(node.callee.object)
      if (root && !isLocal(root)) {
        found = true
        return
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') {
        continue
      }
      if (Array.isArray(child)) {
        child.forEach(visit)
      } else {
        visit(child)
      }
    }
  }
  visit(selector.body)
  return found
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
  if (
    ALLOCATING_METHODS.has(method) ||
    (identifierName(unwrapExpression(callee?.object)) === 'Object' &&
      ALLOCATING_OBJECT_STATICS.has(method))
  ) {
    return true
  }
  if (callee?.type === 'MemberExpression' && ARRAY_CHAIN_PASSTHROUGH_METHODS.has(method)) {
    return allocates(callee.object, everyBranch, selector, state, helpers, seen)
  }
  return false
}

// Inspect one delegated module helper hop to catch hidden allocations; leave unresolved helpers alone.
export function expandThroughNamedHelper(rawExpression, owner, state, helpers) {
  const expression = unwrapExpression(rawExpression)
  const callee = expression?.type === 'CallExpression' ? unwrapExpression(expression.callee) : null
  const helper = callee?.type === 'Identifier' ? helpers.resolveSelector(callee, state) : undefined
  const returned = helper ? helpers.returnedExpressions(helper) : []
  return returned.length > 0 &&
    returned.every((entry) => allocates(entry, true, helper, state, helpers))
    ? returned.map((expr) => ({ expr, owner: helper }))
    : [{ expr: expression, owner }]
}

/** Unwrap one flatMap array level when returning an array; non-array returns survive flatMap as direct elements. */
function flatMapElementValues(rawExpr, owner, state, helpers, seen) {
  const expr = unwrapExpression(rawExpr)
  if (!expr || seen.has(expr)) {
    return []
  }
  if (expr.type === 'ConditionalExpression') {
    return [
      ...flatMapElementValues(expr.consequent, owner, state, helpers, seen),
      ...flatMapElementValues(expr.alternate, owner, state, helpers, seen)
    ]
  }
  if (expr.type === 'LogicalExpression') {
    return [
      ...flatMapElementValues(expr.left, owner, state, helpers, seen),
      ...flatMapElementValues(expr.right, owner, state, helpers, seen)
    ]
  }
  if (expr.type === 'ArrayExpression') {
    return expr.elements.filter(Boolean).map((element) => ({ expr: element, owner }))
  }
  if (expr.type === 'Identifier') {
    const init = resolveSelectorLocalConst(expr, owner, state, helpers.variableFor)
    if (init) {
      seen.add(expr)
      return flatMapElementValues(init, owner, state, helpers, seen)
    }
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee)
    const method = propertyName(callee)
    if (
      identifierName(unwrapExpression(callee?.object)) === 'Object' &&
      (method === 'keys' || method === 'values')
    ) {
      // flatMap consumes the outer array from Object.keys/values, leaving primitive keys or stored values.
      return []
    }
    if (method === 'map' || method === 'flatMap' || ELEMENT_PRESERVING_ARRAY_METHODS.has(method)) {
      return nestedFreshValues(expr, owner, state, helpers, seen)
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
  return [{ expr, owner }]
}

/** useShallow compares one level deep, so a fresh reference nested inside its result never matches. */
export function nestedFreshValues(rawExpression, owner, state, helpers, seen = new Set()) {
  const expression = unwrapExpression(rawExpression)
  if (!expression || seen.has(expression)) {
    return []
  }
  seen.add(expression)
  if (expression.type === 'Identifier') {
    const init = resolveSelectorLocalConst(expression, owner, state, helpers.variableFor)
    return init ? nestedFreshValues(init, owner, state, helpers, seen) : []
  }
  if (expression.type === 'ConditionalExpression') {
    return [
      ...nestedFreshValues(expression.consequent, owner, state, helpers, seen),
      ...nestedFreshValues(expression.alternate, owner, state, helpers, seen)
    ]
  }
  if (expression.type === 'LogicalExpression') {
    return [
      ...nestedFreshValues(expression.left, owner, state, helpers, seen),
      ...nestedFreshValues(expression.right, owner, state, helpers, seen)
    ]
  }
  if (expression.type === 'ObjectExpression') {
    return expression.properties
      .map((property) => (property.type === 'Property' ? property.value : null))
      .filter(Boolean)
      .map((expr) => ({ expr, owner }))
  }
  if (expression.type === 'ArrayExpression') {
    return expression.elements.filter(Boolean).map((expr) => ({ expr, owner }))
  }
  if (expression.type === 'CallExpression') {
    const callee = unwrapExpression(expression.callee)
    const method = propertyName(callee)
    if (identifierName(unwrapExpression(callee?.object)) === 'Object' && method === 'entries') {
      // Object.entries allocates a fresh [key, value] tuple per entry, defeating 1-level shallow equality.
      return [{ expr: expression, owner }]
    }
    if (ELEMENT_PRESERVING_ARRAY_METHODS.has(method)) {
      return nestedFreshValues(callee?.object, owner, state, helpers, seen)
    }
    if (method === 'map' || method === 'flatMap') {
      const mapper = helpers.resolveSelector(expression.arguments[0], state)
      if (mapper && !seen.has(mapper)) {
        seen.add(mapper)
        const mapped = helpers.returnedExpressions(mapper)
        return method === 'flatMap'
          ? mapped.flatMap((expr) => flatMapElementValues(expr, mapper, state, helpers, seen))
          : mapped.map((expr) => ({ expr, owner: mapper }))
      }
    }
  }
  return []
}
