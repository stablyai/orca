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

/**
 * Earliest top-level statement index in `selector.body.body` where each local variable
 * is unconditionally written into an outer cache (`cached = { rows }` or `cache.set(k, rows)`).
 */
export function cachedVarWriteIndices(selector, state, variableFor) {
  const earliestWrite = new Map()
  if (!selector || selector.body?.type !== 'BlockStatement') {
    return earliestWrite
  }
  const isLocalVar = (variable) => {
    const defNode = variable?.defs[0]?.node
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
  const intersectSets = (a, b) => {
    const out = new Set()
    for (const item of a) {
      if (b.has(item)) {
        out.add(item)
      }
    }
    return out
  }
  // Only collect local bindings whose exact reference is unconditionally stored in the cache.
  const collectUnconditionalLocalRefs = (rawNode) => {
    const node = unwrapExpression(rawNode)
    if (!node || typeof node !== 'object') {
      return new Set()
    }
    if (node.type === 'Identifier') {
      const variable = variableFor(node, state)
      return variable && isLocalVar(variable) ? new Set([variable]) : new Set()
    }
    if (node.type === 'ConditionalExpression') {
      return intersectSets(
        collectUnconditionalLocalRefs(node.consequent),
        collectUnconditionalLocalRefs(node.alternate)
      )
    }
    if (node.type === 'LogicalExpression') {
      if (node.operator === '&&') {
        return new Set()
      }
      return intersectSets(
        collectUnconditionalLocalRefs(node.left),
        collectUnconditionalLocalRefs(node.right)
      )
    }
    if (node.type === 'ObjectExpression') {
      const found = new Set()
      for (const prop of node.properties) {
        if (prop.type === 'Property') {
          for (const v of collectUnconditionalLocalRefs(prop.value)) {
            found.add(v)
          }
        }
      }
      return found
    }
    if (node.type === 'ArrayExpression') {
      const found = new Set()
      for (const element of node.elements) {
        if (element && element.type !== 'SpreadElement') {
          for (const v of collectUnconditionalLocalRefs(element)) {
            found.add(v)
          }
        }
      }
      return found
    }
    return new Set()
  }
  const recordRefs = (node, stmtIndex) => {
    for (const variable of collectUnconditionalLocalRefs(node)) {
      if (!earliestWrite.has(variable)) {
        earliestWrite.set(variable, stmtIndex)
      }
    }
  }
  for (let i = 0; i < selector.body.body.length; i += 1) {
    const stmt = selector.body.body[i]
    if (stmt?.type !== 'ExpressionStatement') {
      continue
    }
    const expr = unwrapExpression(stmt.expression)
    if (expr?.type === 'AssignmentExpression' && expr.operator === '=') {
      const root = rootId(expr.left)
      if (root && !isLocalVar(variableFor(root, state))) {
        recordRefs(expr.right, i)
      }
    } else if (
      expr?.type === 'CallExpression' &&
      !expr.optional &&
      expr.callee?.type === 'MemberExpression' &&
      !expr.callee.computed &&
      identifierName(expr.callee.property) === 'set'
    ) {
      const root = rootId(expr.callee.object)
      if (root && !isLocalVar(variableFor(root, state))) {
        const valueArg = expr.arguments.at(-1)
        if (valueArg) {
          recordRefs(valueArg, i)
        }
      }
    }
  }
  return earliestWrite
}

export function isReturnPrecededByCacheWrite(
  expression,
  selector,
  cachedWrites,
  state,
  variableFor,
  returnSite = expression
) {
  if (!cachedWrites || cachedWrites.size === 0 || selector?.body?.type !== 'BlockStatement') {
    return false
  }
  const unwrapped = unwrapExpression(expression)
  if (unwrapped?.type !== 'Identifier') {
    return false
  }
  const writeIndex = cachedWrites.get(variableFor(unwrapped, state))
  if (writeIndex === undefined) {
    return false
  }
  let topStmt = unwrapExpression(returnSite) ?? unwrapped
  while (topStmt && topStmt.parent !== selector.body) {
    topStmt = topStmt.parent
  }
  const returnStmtIndex = topStmt ? selector.body.body.indexOf(topStmt) : -1
  return returnStmtIndex !== -1 && writeIndex <= returnStmtIndex
}

function isModuleLevelFunction(fn) {
  if (!fn) {
    return false
  }
  const isTopLevel = (node) =>
    node?.parent?.type === 'Program' ||
    (node?.parent?.type === 'ExportNamedDeclaration' && node.parent.parent?.type === 'Program')
  return (
    isTopLevel(fn) ||
    (fn.parent?.type === 'VariableDeclarator' &&
      Boolean(fn.parent.parent) &&
      isTopLevel(fn.parent.parent))
  )
}

export function isCachedModuleBinding(
  expression,
  owner,
  state,
  cacheMap,
  variableFor,
  returnSite = expression
) {
  if (!isModuleLevelFunction(owner)) {
    return false
  }
  let cachedWrites = cacheMap.get(owner)
  if (!cachedWrites) {
    cachedWrites = cachedVarWriteIndices(owner, state, variableFor)
    cacheMap.set(owner, cachedWrites)
  }
  return isReturnPrecededByCacheWrite(
    expression,
    owner,
    cachedWrites,
    state,
    variableFor,
    returnSite
  )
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
  if (callee?.type === 'Identifier' && helpers?.resolveSelector && state) {
    const helper = helpers.resolveSelector(callee, state)
    if (helper && !seen.has(helper)) {
      const helperReturns = helpers.returnedExpressions(helper)
      if (helperReturns.length > 0) {
        const nextSeen = new Set(seen)
        nextSeen.add(helper)
        return helperReturns.every((entry) =>
          allocates(entry, true, helper, state, helpers, nextSeen)
        )
      }
    }
  }
  return false
}

// Inspect one delegated module helper hop (including local const aliases to helper calls) to catch hidden allocations.
export function expandThroughNamedHelper(rawExpression, owner, state, helpers, seen = new Set()) {
  const expression = unwrapExpression(rawExpression)
  if (expression?.type === 'Identifier' && owner && !seen.has(expression)) {
    const init = resolveSelectorLocalConst(expression, owner, state, helpers.variableFor)
    if (init) {
      seen.add(expression)
      const expanded = expandThroughNamedHelper(init, owner, state, helpers, seen)
      if (expanded.some((entry) => entry.owner !== owner)) {
        return expanded
      }
    }
  }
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
    return expr.elements
      .filter(Boolean)
      .flatMap((element) =>
        element.type === 'SpreadElement'
          ? nestedFreshValues(element.argument, owner, state, helpers, seen)
          : [{ expr: element, owner }]
      )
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
    return expression.properties.flatMap((property) => {
      if (property.type === 'Property') {
        return [{ expr: property.value, owner }]
      }
      if (property.type === 'SpreadElement') {
        return nestedFreshValues(property.argument, owner, state, helpers, seen)
      }
      return []
    })
  }
  if (expression.type === 'ArrayExpression') {
    return expression.elements
      .filter(Boolean)
      .flatMap((element) =>
        element.type === 'SpreadElement'
          ? nestedFreshValues(element.argument, owner, state, helpers, seen)
          : [{ expr: element, owner }]
      )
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
    if (callee?.type === 'Identifier') {
      const helper = helpers.resolveSelector(callee, state)
      if (helper && !seen.has(helper)) {
        seen.add(helper)
        const helperReturns = helpers.returnedExpressions(helper)
        if (
          helperReturns.length > 0 &&
          helperReturns.every((ret) => allocates(ret, true, helper, state, helpers))
        ) {
          return helperReturns.flatMap((ret) =>
            nestedFreshValues(ret, helper, state, helpers, seen)
          )
        }
      }
    }
    if (method === 'map' || method === 'flatMap') {
      const mapperArg = unwrapExpression(expression.arguments[0])
      if (
        mapperArg?.type === 'MemberExpression' &&
        !mapperArg.optional &&
        identifierName(unwrapExpression(mapperArg.object)) === 'Object'
      ) {
        const staticMethod = propertyName(mapperArg)
        if (method === 'flatMap') {
          return staticMethod === 'entries' ? [{ expr: expression, owner }] : []
        }
        return ALLOCATING_OBJECT_STATICS.has(staticMethod) ? [{ expr: expression, owner }] : []
      }
      const mapper = helpers.resolveSelector(mapperArg, state)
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
