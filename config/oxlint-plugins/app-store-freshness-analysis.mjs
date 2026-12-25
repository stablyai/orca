import { unwrapExpression } from './app-store-key-hooks-rules.mjs'
import {
  ARRAY_STORE_FIELDS,
  destructuredPropertyKey,
  MAP_STORE_FIELDS
} from './app-store-selector-cache.mjs'

const ALLOCATING_METHODS = new Set([
  'entries',
  'filter',
  'flat',
  'flatMap',
  'map',
  'toReversed',
  'toSorted',
  'toSpliced',
  'with'
])
const ALLOCATING_ARRAY_STATICS = new Set(['from', 'of'])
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
const ARRAY_CHAIN_PASSTHROUGH_METHODS = new Set(['copyWithin', 'fill', 'reverse', 'sort'])
const MAP_TYPE_NAME = /\b(?:ReadonlyMap|Map|AcceptedAgentStatuses)\b/
const ARRAY_TYPE_NAME = /\[\s*\]|\b(?:Readonly)?Array\s*</

function isKnownString(rawNode) {
  const node = unwrapExpression(rawNode)
  return (
    (node?.type === 'Literal' && typeof node.value === 'string') || node?.type === 'TemplateLiteral'
  )
}

function isTupleYieldingMap(rawNode, owner, state, helpers, seen = new Set()) {
  const node = unwrapExpression(rawNode)
  if (!node || seen.has(node)) {
    return false
  }
  seen.add(node)
  if (node.type === 'NewExpression' && identifierName(unwrapExpression(node.callee)) === 'Map') {
    return true
  }
  if (node.type === 'MemberExpression') {
    const prop = propertyName(node)
    if (prop && MAP_STORE_FIELDS.has(prop)) {
      return true
    }
  }
  if (node.type === 'Identifier') {
    const variable = helpers?.variableFor?.(node, state)
    if (variable && helpers?.mapVars?.has(variable)) {
      return true
    }
    const destructuredKey = destructuredPropertyKey(variable)
    if (destructuredKey && MAP_STORE_FIELDS.has(destructuredKey)) {
      return true
    }
    const def = variable?.defs.length === 1 ? variable.defs[0] : null
    if (
      def?.type === 'Parameter' &&
      def.name?.typeAnnotation &&
      state?.sourceCode &&
      MAP_TYPE_NAME.test(state.sourceCode.getText(def.name.typeAnnotation))
    ) {
      return true
    }
    const init = resolveSelectorLocalConst(node, owner, state, helpers.variableFor)
    if (init) {
      return isTupleYieldingMap(init, owner, state, helpers, seen)
    }
  }
  return false
}

function isKnownArray(rawNode, owner, state, helpers, seen = new Set()) {
  const node = unwrapExpression(rawNode)
  if (!node || seen.has(node)) {
    return false
  }
  if (allocates(node, false, owner, state, helpers, new Set(seen))) {
    return true
  }
  seen.add(node)
  if (node.type === 'MemberExpression') {
    const prop = propertyName(node)
    if (prop && ARRAY_STORE_FIELDS.has(prop)) {
      return true
    }
  }
  if (node.type === 'Identifier') {
    const variable = helpers?.variableFor?.(node, state)
    if (variable && helpers?.arrayVars?.has(variable)) {
      return true
    }
    const destructuredKey = destructuredPropertyKey(variable)
    if (destructuredKey && ARRAY_STORE_FIELDS.has(destructuredKey)) {
      return true
    }
    const def = variable?.defs.length === 1 ? variable.defs[0] : null
    if (
      def?.type === 'Parameter' &&
      def.name?.typeAnnotation &&
      state?.sourceCode &&
      ARRAY_TYPE_NAME.test(state.sourceCode.getText(def.name.typeAnnotation))
    ) {
      return true
    }
    const init = resolveSelectorLocalConst(node, owner, state, helpers.variableFor)
    if (init) {
      return isKnownArray(init, owner, state, helpers, seen)
    }
  }
  return false
}

const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
])

export function returnedExpressions(selector) {
  if (!FUNCTION_NODES.has(selector?.type)) {
    return []
  }
  if (selector.body.type !== 'BlockStatement') {
    return [selector.body]
  }
  const expressions = []
  const visit = (node) => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (node !== selector.body && FUNCTION_NODES.has(node.type)) {
      return
    }
    if (node.type === 'ReturnStatement') {
      if (node.argument) {
        expressions.push(node.argument)
      }
      return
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
  return expressions
}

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
  const receiverName = identifierName(unwrapExpression(callee?.object))
  if (
    ALLOCATING_METHODS.has(method) ||
    (receiverName === 'Object' && ALLOCATING_OBJECT_STATICS.has(method)) ||
    (receiverName === 'Array' && ALLOCATING_ARRAY_STATICS.has(method))
  ) {
    return true
  }
  if (callee?.type === 'MemberExpression' && method === 'concat') {
    return !isKnownString(callee.object)
  }
  if (callee?.type === 'MemberExpression' && method === 'slice') {
    return isKnownArray(callee.object, selector, state, helpers, new Set(seen))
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
    if (
      method === 'map' ||
      method === 'flatMap' ||
      ELEMENT_PRESERVING_ARRAY_METHODS.has(method) ||
      (identifierName(unwrapExpression(callee?.object)) === 'Array' &&
        ALLOCATING_ARRAY_STATICS.has(method))
    ) {
      return nestedFreshValues(expr, owner, state, helpers, seen)
    }
    if (callee?.type === 'Identifier') {
      const helper = helpers.resolveSelector(callee, state)
      if (helper) {
        if (seen.has(helper)) {
          return []
        }
        seen.add(helper)
        const helperReturns = helpers.returnedExpressions(helper)
        if (
          helperReturns.length > 0 &&
          helperReturns.every((ret) => allocates(ret, true, helper, state, helpers))
        ) {
          return helperReturns.flatMap((ret) =>
            flatMapElementValues(ret, helper, state, helpers, seen)
          )
        }
        return []
      }
    }
  }
  return [{ expr, owner }]
}

function staticObjectPropertyName(property) {
  if (!property.computed) {
    return identifierName(property.key)
  }
  return property.key?.type === 'Literal' && typeof property.key.value === 'string'
    ? property.key.value
    : null
}

/** useShallow compares one level deep, so a fresh reference nested inside its result never matches. */
export function nestedFreshValues(
  rawExpression,
  owner,
  state,
  helpers,
  seen = new Set(),
  containerVar = null
) {
  const expression = unwrapExpression(rawExpression)
  if (!expression || seen.has(expression)) {
    return []
  }
  seen.add(expression)
  if (expression.type === 'Identifier') {
    const init = resolveSelectorLocalConst(expression, owner, state, helpers.variableFor)
    const localVar = init ? helpers.variableFor(expression, state) : null
    return init ? nestedFreshValues(init, owner, state, helpers, seen, localVar) : []
  }
  if (expression.type === 'ConditionalExpression') {
    return [
      ...nestedFreshValues(expression.consequent, owner, state, helpers, seen, containerVar),
      ...nestedFreshValues(expression.alternate, owner, state, helpers, seen, containerVar)
    ]
  }
  if (expression.type === 'LogicalExpression') {
    return [
      ...nestedFreshValues(expression.left, owner, state, helpers, seen, containerVar),
      ...nestedFreshValues(expression.right, owner, state, helpers, seen, containerVar)
    ]
  }
  if (expression.type === 'ObjectExpression') {
    return expression.properties.flatMap((property) => {
      if (property.type === 'Property') {
        const key = containerVar ? staticObjectPropertyName(property) : null
        return [
          {
            expr: property.value,
            owner,
            propKey: containerVar && key ? { variable: containerVar, key } : null
          }
        ]
      }
      if (property.type === 'SpreadElement') {
        return nestedFreshValues(property.argument, owner, state, helpers, seen)
      }
      return []
    })
  }
  if (expression.type === 'ArrayExpression') {
    return expression.elements.filter(Boolean).flatMap((element) => {
      if (element.type === 'SpreadElement') {
        if (isTupleYieldingMap(element.argument, owner, state, helpers)) {
          return [{ expr: expression, owner }]
        }
        return nestedFreshValues(element.argument, owner, state, helpers, seen)
      }
      return [{ expr: element, owner }]
    })
  }
  if (expression.type === 'CallExpression') {
    const callee = unwrapExpression(expression.callee)
    const method = propertyName(callee)
    const receiverName = identifierName(unwrapExpression(callee?.object))
    if (method === 'entries' && (receiverName === 'Object' || expression.arguments.length === 0)) {
      // Object.entries(x) and map/iterable.entries() allocate fresh [key, value] tuples per entry.
      return [{ expr: expression, owner }]
    }
    if (receiverName === 'Array' && method === 'from') {
      if (expression.arguments.length >= 2) {
        const mapperArg = unwrapExpression(expression.arguments[1])
        if (
          mapperArg?.type === 'MemberExpression' &&
          !mapperArg.optional &&
          identifierName(unwrapExpression(mapperArg.object)) === 'Object' &&
          ALLOCATING_OBJECT_STATICS.has(propertyName(mapperArg))
        ) {
          return [{ expr: expression, owner }]
        }
        const mapper = helpers.resolveSelector(mapperArg, state)
        if (mapper && !seen.has(mapper)) {
          seen.add(mapper)
          return helpers.returnedExpressions(mapper).map((expr) => ({ expr, owner: mapper }))
        }
        return []
      }
      if (isTupleYieldingMap(expression.arguments[0], owner, state, helpers)) {
        return [{ expr: expression, owner }]
      }
      return nestedFreshValues(expression.arguments[0], owner, state, helpers, seen)
    }
    if (receiverName === 'Array' && method === 'of') {
      return expression.arguments.flatMap((arg) =>
        arg.type === 'SpreadElement'
          ? nestedFreshValues(arg.argument, owner, state, helpers, seen)
          : [{ expr: arg, owner }]
      )
    }
    if (method === 'concat') {
      return [
        ...nestedFreshValues(callee?.object, owner, state, helpers, seen),
        ...expression.arguments.flatMap((arg) =>
          arg.type === 'SpreadElement'
            ? nestedFreshValues(arg.argument, owner, state, helpers, seen)
            : flatMapElementValues(arg, owner, state, helpers, seen)
        )
      ]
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
