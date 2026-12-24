import { resolveStaticStringValue, unwrapExpression } from './app-store-key-hooks-rules.mjs'

// Fleet-keyed maps that get a new reference whenever any one host, pane, tab or worktree changes,
// so a whole-map selector re-renders its owner for every other entry's update.
export const HOT_STORE_FIELDS = new Set([
  'runtimeStatusByEnvironmentId',
  'agentStatusByPaneKey',
  'acknowledgedAgentsByPaneKey',
  'paneForegroundAgentByPaneKey',
  'terminalProgressByPaneKey',
  'runtimeAgentOrchestrationByPaneKey',
  'runtimePaneTitlesByTabId',
  'ptyIdsByTabId',
  'gitStatusByWorktree',
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'activeTabIdByWorktree',
  'activeGroupIdByWorktree',
  'browserTabsByWorktree',
  'browserPagesByWorkspace',
  'terminalLayoutsByTabId',
  'lastTerminalInputAtByPaneKey',
  'lastVisitedAtByWorktreeId',
  'agentSenderPublicationsByHost'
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

function selectorLocalConstant(variable, selector) {
  const definition = variable?.defs[0]
  const declaration = definition?.node
  if (definition?.type !== 'Variable' || declaration.parent.kind !== 'const') {
    return null
  }
  for (let parent = declaration.parent; parent; parent = parent.parent) {
    if (parent === selector) {
      return declaration
    }
  }
  return null
}

function unwrapParam(param) {
  return param?.type === 'AssignmentPattern' ? param.left : param
}

function isUndefinedLiteral(rawNode, state, variableFor) {
  const node = unwrapExpression(rawNode)
  if (node?.type !== 'Identifier' || node.name !== 'undefined') {
    return false
  }
  const variable = variableFor(node, state)
  return !variable || variable.defs.length === 0
}

// Resolve only the selector parameter and its local const aliases, never a same-named outer value.
function selectorValue(rawExpression, selector, state, variableFor, seen = new Set()) {
  const expression = unwrapExpression(rawExpression)
  if (expression?.type === 'MemberExpression') {
    const field = propertyName(expression)
    return HOT_STORE_FIELDS.has(field) &&
      selectorValue(expression.object, selector, state, variableFor, seen) === 'state'
      ? field
      : null
  }
  const variable = variableFor(expression, state)
  if (!variable || seen.has(variable)) {
    return null
  }
  seen.add(variable)
  const parameter = unwrapParam(selector.params[0])
  if (parameter?.type === 'Identifier' && variableFor(parameter, state) === variable) {
    return 'state'
  }
  const declaration = selectorLocalConstant(variable, selector)
  const pattern = declaration?.id ?? parameter
  if (pattern?.type === 'ObjectPattern') {
    const property = pattern.properties.find(
      (entry) => entry.type === 'Property' && variable.identifiers.includes(entry.value)
    )
    const field = property && !property.computed ? identifierName(property.key) : null
    if (
      HOT_STORE_FIELDS.has(field) &&
      (pattern === parameter ||
        selectorValue(declaration.init, selector, state, variableFor, seen) === 'state')
    ) {
      return field
    }
  }
  return declaration?.id.type === 'Identifier'
    ? selectorValue(declaration.init, selector, state, variableFor, seen)
    : null
}

/** Fallbacks, branches, local const aliases and one level under useShallow: values reaching the subscriber unchanged. */
function wholeValueCandidates(rawExpression, shallow, localInit, seen = [new Set(), new Set()]) {
  const expression = unwrapExpression(rawExpression)
  const expand = (node, nested = shallow) => wholeValueCandidates(node, nested, localInit, seen)
  if (expression?.type === 'LogicalExpression') {
    // A truthy map on the left of `&&` never reaches the subscriber.
    const sides =
      expression.operator === '&&' ? [expression.right] : [expression.left, expression.right]
    return sides.flatMap((side) => expand(side))
  }
  if (expression?.type === 'ConditionalExpression') {
    return [expression.consequent, expression.alternate].flatMap((branch) => expand(branch))
  }
  // One visited set per shallow depth: an alias can be reached both inside and outside a useShallow value.
  const visited = seen[shallow ? 1 : 0]
  const init =
    expression?.type === 'Identifier' && !visited.has(expression) ? localInit(expression) : null
  if (init) {
    visited.add(expression)
    return [expression, ...expand(init)]
  }
  return shallow
    ? [expression, ...shallowValues(expression, localInit).flatMap((value) => expand(value, false))]
    : [expression]
}

/** A property's static name, or the property itself when its key is only known at runtime. */
function propertyKey(property) {
  if (!property.computed) {
    return String(property.key.name ?? property.key.value)
  }
  return property.key.type === 'Literal' ? String(property.key.value) : property
}

/** A useShallow result's top-level values after local spreads, where a later key overrides an earlier one. */
function shallowValues(rawLiteral, localInit) {
  const literal = unwrapExpression(rawLiteral)
  const byKey = new Map()
  const expanded = new Set()
  const resolve = (rawNode) => {
    let node = unwrapExpression(rawNode)
    for (const chain = new Set(); node?.type === 'Identifier' && !chain.has(node);) {
      chain.add(node)
      node = unwrapExpression(localInit(node))
    }
    return node?.type === 'ObjectExpression' || node?.type === 'ArrayExpression' ? node : null
  }
  // Walked last to first, so the first value seen for a key is the one that survives. A container
  // already expanded at a later position has settled its keys, so each literal is walked once.
  const collect = (container) => {
    if (expanded.has(container)) {
      return
    }
    expanded.add(container)
    const entries =
      container.type === 'ObjectExpression' ? container.properties : container.elements
    for (const entry of entries.toReversed()) {
      if (entry?.type === 'SpreadElement') {
        const spread = resolve(entry.argument)
        if (spread) {
          collect(spread)
        } else if (container.type === 'ObjectExpression') {
          byKey.set(entry, entry.argument)
        }
      } else if (entry) {
        // Array elements keep their own identity: an index override is not modelled, so it errs toward reporting.
        const key = entry.type === 'Property' ? propertyKey(entry) : entry
        if (!byKey.has(key)) {
          byKey.set(key, entry.type === 'Property' ? entry.value : entry)
        }
      }
    }
  }
  if (literal?.type === 'ObjectExpression' || literal?.type === 'ArrayExpression') {
    collect(literal)
  }
  return [...byKey.values()]
}

function hotMapMessage(field) {
  return `The whole ${field} map changes whenever any entry does. Select the derived answer for your own host/item with a stable result (see paired-runtime-parking-capabilities.ts), or add a disable comment with a reason if this consumer needs every entry.`
}

function hotParamFieldForExpression(
  expression,
  hotFieldByParamVar,
  selector,
  state,
  variableFor,
  seen = new Set()
) {
  const unwrapped = unwrapExpression(expression)
  const variable = variableFor(unwrapped, state)
  if (!variable || seen.has(variable)) {
    return null
  }
  seen.add(variable)
  if (hotFieldByParamVar.has(variable)) {
    return hotFieldByParamVar.get(variable)
  }
  const declaration = selectorLocalConstant(variable, selector)
  return declaration?.id.type === 'Identifier'
    ? hotParamFieldForExpression(
        declaration.init,
        hotFieldByParamVar,
        selector,
        state,
        variableFor,
        seen
      )
    : null
}

function fieldList(raw, state, variableFor) {
  let keys = unwrapExpression(raw)
  for (const seen = new Set(); keys?.type === 'Identifier' && !seen.has(keys);) {
    seen.add(keys)
    const declaration = variableFor(keys, state)?.defs[0]?.node
    if (declaration?.type !== 'VariableDeclarator' || declaration.parent.kind !== 'const') {
      return []
    }
    keys = unwrapExpression(declaration.init)
  }
  return keys?.elements ?? []
}

export function inspectWholeHotMapSelector(
  { node, keyHookSpec, selector, shallow, state },
  { returnedExpressions, variableFor }
) {
  if (keyHookSpec && !selector) {
    const selectorArg = node.arguments[keyHookSpec.selectorIndex]
    const selectorOmitted = !selectorArg || isUndefinedLiteral(selectorArg, state, variableFor)
    if (keyHookSpec.optionalSelector && selectorOmitted) {
      const keyArg = node.arguments[keyHookSpec.keyIndices[0]]
      const field = resolveStaticStringValue(keyArg, state.sourceCode)
      if (field && HOT_STORE_FIELDS.has(field)) {
        return { node: keyArg, message: hotMapMessage(field) }
      }
    }
    return null
  }
  if (!selector) {
    return null
  }
  const localInit = (identifier) => {
    const declaration = selectorLocalConstant(variableFor(identifier, state), selector)
    return declaration?.id.type === 'Identifier' ? declaration.init : null
  }
  const reports = new Map()
  if (keyHookSpec && !keyHookSpec.fields) {
    const hotFieldByParamVar = new Map()
    for (let i = 0; i < keyHookSpec.keyIndices.length; i += 1) {
      const field = resolveStaticStringValue(
        node.arguments[keyHookSpec.keyIndices[i]],
        state.sourceCode
      )
      const param = unwrapParam(selector.params[i])
      if (field && HOT_STORE_FIELDS.has(field) && param?.type === 'Identifier') {
        const paramVar = variableFor(param, state)
        if (paramVar) {
          hotFieldByParamVar.set(paramVar, field)
        }
      }
    }
    if (hotFieldByParamVar.size === 0) {
      return null
    }
    for (const expression of returnedExpressions(selector).flatMap((returned) =>
      wholeValueCandidates(returned, shallow, localInit)
    )) {
      const field = hotParamFieldForExpression(
        expression,
        hotFieldByParamVar,
        selector,
        state,
        variableFor
      )
      if (field && !reports.has(field)) {
        reports.set(field, { node: expression, message: hotMapMessage(field) })
      }
    }
    return [...reports.values()]
  }
  const statuses = keyHookSpec?.hostStatuses && variableFor(unwrapParam(selector.params[1]), state)
  const report = (expression, field) => {
    if (HOT_STORE_FIELDS.has(field) && !reports.has(field)) {
      reports.set(field, { node: expression, message: hotMapMessage(field) })
    }
  }
  for (const expression of returnedExpressions(selector).flatMap((returned) =>
    wholeValueCandidates(returned, shallow, localInit)
  )) {
    if (statuses && variableFor(unwrapExpression(expression), state) === statuses) {
      report(expression, 'runtimeStatusByEnvironmentId')
    }
    const field = selectorValue(expression, selector, state, variableFor)
    if (field === 'state' && keyHookSpec?.fields && !keyHookSpec.hostStatuses) {
      const keys = node.arguments[keyHookSpec.selectorIndex - 1]
      for (const key of fieldList(keys, state, variableFor)) {
        report(expression, resolveStaticStringValue(key, state.sourceCode))
      }
    } else {
      report(expression, field)
    }
  }
  return [...reports.values()]
}
