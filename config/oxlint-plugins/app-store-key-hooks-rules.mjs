import { APP_STORE_ACTION_KEYS } from './app-store-action-keys.mjs'
import { isLocalShallowSource } from './app-store-shallow-rule.mjs'

export const STORE_KEY_HOOK_SPECS = {
  useAppStoreFields: { keyIndices: [], selectorIndex: 1, equalityIndex: null, fields: true },
  useAppStoreFieldsWhen: { keyIndices: [], selectorIndex: 2, equalityIndex: null, fields: true },
  useAppStoreEntry: {
    keyIndices: [],
    selectorIndex: 2,
    equalityIndex: null,
    optionalSelector: true
  },
  useAppStoreKey: {
    keyIndices: [0],
    selectorIndex: 1,
    equalityIndex: null,
    optionalSelector: true
  },
  useAppStoreKeyWhen: {
    keyIndices: [1],
    selectorIndex: 2,
    equalityIndex: null,
    optionalSelector: false
  },
  useAppStoreKeys2: {
    keyIndices: [0, 1],
    selectorIndex: 2,
    equalityIndex: 3,
    optionalSelector: false
  },
  useAppStoreKeys2When: {
    keyIndices: [1, 2],
    selectorIndex: 3,
    equalityIndex: 5,
    optionalSelector: false
  },
  useAppStoreKeys3: {
    keyIndices: [0, 1, 2],
    selectorIndex: 3,
    equalityIndex: 4,
    optionalSelector: false
  },
  useAppStoreKeys3When: {
    keyIndices: [1, 2, 3],
    selectorIndex: 4,
    equalityIndex: 6,
    optionalSelector: false
  }
}

export const STORE_KEY_HOOK_TEXT = /\buseAppStore(?:Keys?[23]?|Fields|Entry)(?:When)?\b/

const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
])

function normalizePosix(rawPath) {
  const parts = rawPath.split('/')
  const out = []
  for (const part of parts) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      out.pop()
    } else {
      out.push(part)
    }
  }
  return out.join('/')
}

export function isStoreKeyHooksSource(source, filename) {
  if (typeof source !== 'string') {
    return false
  }
  const clean = source.replace(/\.(?:[cm]?[jt]sx?)$/, '')
  if (clean === '@/store/use-app-store-keys' || clean === '@renderer/store/use-app-store-keys') {
    return true
  }
  if ((clean.startsWith('./') || clean.startsWith('../')) && typeof filename === 'string') {
    const norm = filename.replaceAll('\\', '/')
    const marker = '/src/renderer/src/'
    const idx = norm.lastIndexOf(marker)
    if (idx !== -1) {
      const relFile = norm.slice(idx + marker.length)
      const slash = relFile.lastIndexOf('/')
      const relDir = slash === -1 ? '' : relFile.slice(0, slash)
      return normalizePosix(relDir ? `${relDir}/${clean}` : clean) === 'store/use-app-store-keys'
    }
  }
  return false
}

export function unwrapExpression(node) {
  let current = node
  while (
    current &&
    (current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'ChainExpression')
  ) {
    current = current.expression
  }
  return current
}

export function staticStringValue(rawNode) {
  const node = unwrapExpression(rawNode)
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (
    node?.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0]?.value?.cooked ?? null
  }
  return null
}

function identifierName(node) {
  return node?.type === 'Identifier' ? node.name : null
}

function variableFor(node, sourceCode) {
  const name = identifierName(node)
  for (let scope = name && sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name)
    if (variable) {
      return variable
    }
  }
  return null
}

export function resolveStaticStringValue(rawNode, sourceCode, seen = new Set()) {
  const literal = staticStringValue(rawNode)
  if (literal !== null) {
    return literal
  }
  const node = unwrapExpression(rawNode)
  if (!node || node.type !== 'Identifier' || !sourceCode || seen.has(node)) {
    return null
  }
  seen.add(node)
  const variable = variableFor(node, sourceCode)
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
  return resolveStaticStringValue(def.node.init, sourceCode, seen)
}

function isUnshadowedGlobal(node, sourceCode) {
  const variable = variableFor(node, sourceCode)
  return !variable || variable.defs.length === 0
}

export function isNullishExpression(rawNode, sourceCode) {
  const node = unwrapExpression(rawNode)
  if (!node) {
    return true
  }
  if (node.type === 'Literal' && node.value === null) {
    return true
  }
  if (node.type === 'UnaryExpression' && node.operator === 'void') {
    return true
  }
  return (
    node.type === 'Identifier' && node.name === 'undefined' && isUnshadowedGlobal(node, sourceCode)
  )
}

export function isExplicitObjectIs(rawNode, sourceCode) {
  const node = unwrapExpression(rawNode)
  if (!node || node.type !== 'MemberExpression' || node.optional) {
    return false
  }
  const obj = unwrapExpression(node.object)
  const prop = node.computed ? staticStringValue(node.property) : identifierName(node.property)
  return (
    obj?.type === 'Identifier' &&
    obj.name === 'Object' &&
    isUnshadowedGlobal(obj, sourceCode) &&
    prop === 'is'
  )
}

export function isObjectIsExpression(rawNode, sourceCode) {
  return isNullishExpression(rawNode, sourceCode) || isExplicitObjectIs(rawNode, sourceCode)
}

function staticPropertyKey(member) {
  if (!member.computed) {
    return identifierName(member.property)
  }
  return staticStringValue(member.property)
}

function isMutatedOrCalledMember(member) {
  let current = member
  while (
    current.parent &&
    (current.parent.type === 'ChainExpression' ||
      current.parent.type === 'ParenthesizedExpression' ||
      current.parent.type === 'TSNonNullExpression' ||
      current.parent.type === 'TSAsExpression' ||
      current.parent.type === 'TSSatisfiesExpression')
  ) {
    current = current.parent
  }
  const parent = current.parent
  if (!parent) {
    return false
  }
  // Calling a store method (e.g. `s.getKnownWorktreeById(...)`) reads arbitrary extra keys via `get()`.
  if (parent.type === 'CallExpression' && parent.callee === current) {
    return true
  }
  if (parent.type === 'AssignmentExpression' && parent.left === current) {
    return true
  }
  if (parent.type === 'UpdateExpression' && parent.argument === current) {
    return true
  }
  return (
    parent.type === 'UnaryExpression' && parent.operator === 'delete' && parent.argument === current
  )
}

/** Collect static top-level AppState keys if `selector` only reads static properties of its state param. */
function collectSimpleTopLevelKeys(selector, sourceCode) {
  if (!selector || !FUNCTION_NODES.has(selector.type) || selector.params.length !== 1) {
    return null
  }
  const param = selector.params[0]
  if (param.type === 'ObjectPattern') {
    const keys = new Set()
    for (const prop of param.properties) {
      if (prop.type !== 'Property') {
        return null
      }
      const key = prop.computed
        ? staticStringValue(prop.key)
        : (identifierName(prop.key) ?? staticStringValue(prop.key))
      if (!key) {
        return null
      }
      keys.add(key)
    }
    return keys.size >= 1 ? keys : null
  }
  if (param.type !== 'Identifier') {
    return null
  }
  const paramVar = variableFor(param, sourceCode)
  if (!paramVar || paramVar.references.length === 0) {
    return null
  }
  const keys = new Set()
  for (const ref of paramVar.references) {
    const id = ref.identifier
    if (id === param || ref.isWrite()) {
      return null
    }
    let current = id
    while (
      current.parent &&
      (current.parent.type === 'ParenthesizedExpression' ||
        current.parent.type === 'TSNonNullExpression' ||
        current.parent.type === 'TSAsExpression' ||
        current.parent.type === 'TSSatisfiesExpression')
    ) {
      current = current.parent
    }
    const parent = current.parent
    if (!parent || parent.type !== 'MemberExpression' || parent.object !== current) {
      return null
    }
    if (isMutatedOrCalledMember(parent)) {
      return null
    }
    const key = staticPropertyKey(parent)
    if (!key) {
      return null
    }
    keys.add(key)
  }
  return keys.size >= 1 ? keys : null
}

const USE_APP_STORE_TEXT = /\buseAppStore\b/

/**
 * Flags static inline `useAppStore(...)` selectors so high-fanout components
 * subscribe through `useAppStoreKey[When]` / `useAppStoreFields[When]`
 * instead of registering wildcard store listeners.
 */
export function createPreferKeyScopedSelectorRule(context) {
  if (!USE_APP_STORE_TEXT.test(context.sourceCode.text)) {
    return {}
  }
  const normalized = context.filename.replaceAll('\\', '/')
  if (!normalized.includes('/src/renderer/src/') || /\.(?:test|spec)\.[^/]+$/.test(normalized)) {
    return {}
  }
  const sourceCode = context.sourceCode
  const appStoreVars = new Set()
  const shallowVars = new Set()
  const callbackVars = new Set()
  const trackedNames = new Set()
  const calls = []

  const unwrapPreferKeySelector = (rawArg, seen = new Set()) => {
    let arg = unwrapExpression(rawArg)
    while (arg) {
      if (arg.type === 'CallExpression' && arg.arguments.length >= 1) {
        const argCallee = unwrapExpression(arg.callee)
        const isTrackedWrapper =
          argCallee?.type === 'Identifier' &&
          trackedNames.has(argCallee.name) &&
          (shallowVars.has(variableFor(argCallee, sourceCode)) ||
            callbackVars.has(variableFor(argCallee, sourceCode)))
        const isReactCallback =
          argCallee?.type === 'MemberExpression' &&
          !argCallee.computed &&
          identifierName(argCallee.property) === 'useCallback' &&
          identifierName(unwrapExpression(argCallee.object)) === 'React'
        if (isTrackedWrapper || isReactCallback) {
          arg = unwrapExpression(arg.arguments[0])
          continue
        }
      }
      if (arg.type === 'Identifier' && !seen.has(arg)) {
        const variable = variableFor(arg, sourceCode)
        const def = variable?.defs.length === 1 ? variable.defs[0] : null
        if (
          def?.type === 'Variable' &&
          def.node.type === 'VariableDeclarator' &&
          def.node.id?.type === 'Identifier' &&
          def.node.parent?.kind === 'const' &&
          def.node.init
        ) {
          seen.add(arg)
          arg = unwrapExpression(def.node.init)
          continue
        }
      }
      break
    }
    return arg
  }

  return {
    ImportDeclaration(node) {
      const source = node.source?.value
      for (const specifier of node.specifiers) {
        if (specifier.type !== 'ImportSpecifier') {
          continue
        }
        const imported = identifierName(specifier.imported)
        const isAppStore = imported === 'useAppStore'
        const isShallow =
          imported === 'useShallow' &&
          (source === 'zustand/react/shallow' || isLocalShallowSource(source))
        const isCallback = imported === 'useCallback' && source === 'react'
        if (!isAppStore && !isShallow && !isCallback) {
          continue
        }
        const variable = variableFor(specifier.local, sourceCode)
        if (!variable) {
          continue
        }
        trackedNames.add(specifier.local.name)
        if (isAppStore) {
          appStoreVars.add(variable)
        } else if (isShallow) {
          shallowVars.add(variable)
        } else {
          callbackVars.add(variable)
        }
      }
    },
    CallExpression(node) {
      if (node.optional !== true && node.arguments.length >= 1) {
        const callee = unwrapExpression(node.callee)
        if (callee?.type === 'Identifier') {
          calls.push({ node, callee })
        }
      }
    },
    'Program:exit'() {
      if (appStoreVars.size === 0) {
        return
      }
      for (const { node, callee } of calls) {
        if (!trackedNames.has(callee.name) || !appStoreVars.has(variableFor(callee, sourceCode))) {
          continue
        }
        const arg = unwrapPreferKeySelector(node.arguments[0])
        if (!arg || !FUNCTION_NODES.has(arg.type)) {
          continue
        }
        const keys = collectSimpleTopLevelKeys(arg, sourceCode)
        if (!keys) {
          continue
        }
        const keyList = [...keys]
        // Store actions/methods can read arbitrary keys via `get()`, so never narrow mixed action+state selectors.
        if (keyList.some((key) => APP_STORE_ACTION_KEYS.has(key))) {
          continue
        }
        const hookName = keyList.length === 1 ? 'useAppStoreKey' : 'useAppStoreFields'
        context.report({
          node,
          message: `This selector only reads ${keyList.map((k) => `'${k}'`).join(', ')}. Use \`${hookName}\` (or \`${hookName}When\`) from '@/store/use-app-store-keys' to avoid registering a wildcard useAppStore listener.`
        })
      }
    }
  }
}

export function noWildcardSubscriptionRule(context) {
  if (/\.(?:test|spec)\.[^/\\]+$/.test(context.filename)) {
    return {}
  }
  const sourceCode = context.sourceCode
  if (!/\b(?:useAppStore|useAppStateValue)\b/.test(sourceCode.text)) {
    return {}
  }
  const safeMembers = new Set(['getState', 'getInitialState', 'setState', 'subscribeKeys'])
  return {
    ImportDeclaration(node) {
      for (const spec of node.specifiers) {
        if (
          spec.type !== 'ImportSpecifier' ||
          !['useAppStore', 'useAppStateValue'].includes(spec.imported.name)
        ) {
          continue
        }
        const binding = variableFor(spec.local, sourceCode)
        for (const ref of binding?.references ?? []) {
          const id = ref.identifier
          const parent = id.parent
          if (['TSQualifiedName', 'TSTypeQuery', 'BinaryExpression'].includes(parent.type)) {
            continue
          }
          if (
            parent.type === 'MemberExpression' &&
            parent.object === id &&
            safeMembers.has(parent.computed ? parent.property.value : parent.property.name)
          ) {
            continue
          }
          // Passing or aliasing the store or its subscribe method also escapes keyed dispatch.
          context.report({
            node: id,
            message:
              'Wildcard app store subscription. Use useAppStoreKey, useAppStoreFields, useAppStoreEntry or subscribeAppStoreKeys.'
          })
        }
      }
    }
  }
}
