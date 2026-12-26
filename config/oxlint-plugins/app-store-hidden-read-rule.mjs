import { staticStringValue, unwrapExpression } from './app-store-key-hooks-rules.mjs'

const liveReads = new Set([
  'getAppStoreState',
  'readAppStoreState',
  'readRuntimeStatuses',
  'readRuntimeStatusesForView',
  'getProviderRuntimeContextKey',
  'getEnvironmentRuntimeContextKey',
  'getProviderRuntimeSessionGeneration'
])

function memberName(member) {
  return member.computed ? staticStringValue(member.property) : member.property.name
}

function bindingName(id, state, variableFor) {
  const definition = variableFor(id, state)?.defs[0]?.node
  return definition?.type === 'ImportSpecifier' ? definition.imported.name : id?.name
}

function isLiveRead(raw, state, variableFor, seen = new Set()) {
  const callee = unwrapExpression(raw)
  if (!callee || seen.has(callee)) {
    return false
  }
  seen.add(callee)
  if (callee.type === 'MemberExpression') {
    const name = memberName(callee)
    return (
      name === 'getState' ||
      name === 'setState' ||
      bindingName(unwrapExpression(callee.object), state, variableFor) === 'appStoreActions'
    )
  }
  if (callee.type !== 'Identifier') {
    return false
  }
  if (liveReads.has(bindingName(callee, state, variableFor))) {
    return true
  }
  const definition = variableFor(callee, state)?.defs[0]?.node
  if (definition?.type !== 'VariableDeclarator' || definition.parent.kind !== 'const') {
    return false
  }
  if (definition.id.type === 'ObjectPattern') {
    return ['useAppStore', 'appStoreActions'].includes(
      bindingName(unwrapExpression(definition.init), state, variableFor)
    )
  }
  return isLiveRead(definition.init, state, variableFor, seen)
}

// Check only calls reachable from a keyed selector, including local helpers.
export function hiddenReadInspector({ resolveSelector, variableFor }) {
  const calls = []
  function findRead(owner, state, seen) {
    if (!owner || seen.has(owner)) {
      return null
    }
    seen.add(owner)
    for (const call of calls) {
      if (call.range[0] < owner.range[0] || call.range[1] > owner.range[1]) {
        continue
      }
      if (
        isLiveRead(call.callee, state, variableFor) ||
        findRead(resolveSelector(call.callee, state), state, seen)
      ) {
        return call
      }
    }
    return null
  }
  function inspect({ node, keyHookSpec, selector, state }) {
    if (!keyHookSpec || keyHookSpec.hostStatuses) {
      return null
    }
    const arg = node.arguments[keyHookSpec.selectorIndex]
    const read = selector
      ? findRead(selector, state, new Set())
      : isLiveRead(arg, state, variableFor)
        ? arg
        : null
    return read
      ? {
          node: read,
          message:
            'Read store data through the declared selector inputs. Move imperative reads and actions to event handlers.'
        }
      : null
  }
  return { calls, inspect }
}
