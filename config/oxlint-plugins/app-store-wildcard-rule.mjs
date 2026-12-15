import { staticStringValue } from './app-store-key-hooks-rules.mjs'

export const VIEW_HOOKS = new Set(['useAppStateValue', 'useSourceControlState'])

const joined = {
  fields: true,
  hostStatuses: true,
  keyIndices: [],
  selectorIndex: 0,
  equalityIndex: 1
}
export const HOST_STATUS_HOOKS = new Map([
  ['useAppStoreWithHostStatuses', joined],
  ['useAppStateValueWithHostStatuses', joined],
  ['useAppStoreWithHostStatusesWhen', { ...joined, selectorIndex: 1, equalityIndex: 3 }]
])

const safeMembers = new Set(['getState', 'getInitialState', 'setState', 'subscribeKeys'])

function memberName(node) {
  return node.computed ? staticStringValue(node.property) : node.property.name
}

function references(sourceCode, declaration) {
  return sourceCode
    .getDeclaredVariables(declaration)
    .flatMap((variable) => variable.references.map((ref) => ref.identifier))
}

function subscribesToView(node) {
  const parent = node.parent
  return (
    (parent.type === 'CallExpression' && parent.callee === node) ||
    (parent.type === 'MemberExpression' &&
      parent.object === node &&
      memberName(parent) === 'subscribe')
  )
}

export function noWildcardSubscriptionRule(context) {
  const sourceCode = context.sourceCode
  if (
    /\.(?:test|spec)\.[^/\\]+$/.test(context.filename) ||
    !/\b(?:useAppStore|useAppStateV|useSourceControlState)/.test(sourceCode.text)
  ) {
    return {}
  }
  function report(node) {
    context.report({
      node,
      message:
        'Wildcard app store subscription. Use useAppStoreKey, useAppStoreFields, useAppStoreEntry or subscribeAppStoreKeys.'
    })
  }
  function inspect(name, id) {
    const parent = id.parent
    if (['TSQualifiedName', 'TSTypeQuery', 'BinaryExpression'].includes(parent.type)) {
      return
    }
    if (name === 'useAppStateView') {
      if (parent.type !== 'CallExpression' || parent.callee !== id) {
        return
      }
      // Getting a view is free. Calling the returned store or subscribing to it is broad.
      const owner = parent.parent
      const views = owner.type === 'VariableDeclarator' ? references(sourceCode, owner) : [parent]
      views.filter(subscribesToView).forEach(report)
    } else if (name === 'useAppStore' || VIEW_HOOKS.has(name) || HOST_STATUS_HOOKS.has(name)) {
      if (
        parent.type === 'MemberExpression' &&
        parent.object === id &&
        safeMembers.has(memberName(parent))
      ) {
        return
      }
      report(id)
    }
  }
  return {
    ImportDeclaration(node) {
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportSpecifier') {
          const name = spec.imported.name
          if (name?.startsWith('useApp') || name === 'useSourceControlState') {
            for (const id of references(sourceCode, spec)) {
              inspect(name, id)
            }
          }
        } else if (spec.type === 'ImportNamespaceSpecifier') {
          for (const id of references(sourceCode, spec)) {
            const access = id.parent
            if (access.type === 'MemberExpression' && access.object === id) {
              inspect(memberName(access), access)
            }
          }
        }
      }
    }
  }
}
