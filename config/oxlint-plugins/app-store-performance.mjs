import { createNoActionSelectorRule } from './app-store-action-rule.mjs'
import {
  allocates,
  cachedVarWriteIndices,
  expandThroughNamedHelper,
  isReturnPrecededByCacheWrite,
  nestedFreshValues
} from './app-store-freshness-analysis.mjs'
import { createNoFullStateSpreadInSetRule } from './app-store-full-spread-rule.mjs'
import { inspectWholeHotMapSelector } from './app-store-hot-map-rule.mjs'
import {
  createPreferKeyScopedSelectorRule,
  isExplicitObjectIs,
  isNullishExpression,
  isStoreKeyHooksSource,
  STORE_KEY_HOOK_SPECS,
  unwrapExpression
} from './app-store-key-hooks-rules.mjs'
import {
  createNoZustandShallowRule,
  isLocalShallowSource,
  ZUSTAND_SHALLOW_SOURCES
} from './app-store-shallow-rule.mjs'

const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
])

function identifierName(node) {
  return node?.type === 'Identifier' ? node.name : null
}

function functionNode(node) {
  return FUNCTION_NODES.has(node?.type) ? node : null
}

function returnedExpressions(selector) {
  if (!functionNode(selector)) {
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

function resolveConstInit(id, state) {
  if (id?.type !== 'Identifier') {
    return null
  }
  const variable = variableFor(id, state)
  if (!variable || variable.defs.length !== 1) {
    return null
  }
  const def = variable.defs[0]
  return def.type === 'Variable' &&
    def.node.type === 'VariableDeclarator' &&
    def.node.id?.type === 'Identifier' &&
    def.node.parent?.kind === 'const' &&
    def.node.init
    ? def.node.init
    : null
}

function unwrapShallowSelector(rawSelector, state, seen = new Set()) {
  const selector = unwrapCallback(rawSelector, state)
  if (
    selector?.type === 'CallExpression' &&
    selector.callee.type === 'Identifier' &&
    state.hookNames.has(selector.callee.name) &&
    state.shallowHooks.has(variableFor(selector.callee, state))
  ) {
    return { selector: selector.arguments[0], shallow: true }
  }
  if (selector?.type === 'Identifier' && !seen.has(selector)) {
    const init = resolveConstInit(selector, state)
    if (init) {
      seen.add(selector)
      const inner = unwrapShallowSelector(init, state, seen)
      if (inner.shallow) {
        return inner
      }
    }
  }
  return { selector, shallow: false }
}

function unwrapCallback(rawNode, state) {
  let node = unwrapExpression(rawNode)
  while (node?.type === 'CallExpression' && node.arguments.length >= 1) {
    const callee = unwrapExpression(node.callee)
    const isUseCallback =
      (callee?.type === 'Identifier' &&
        state.hookNames.has(callee.name) &&
        state.callbackHooks.has(variableFor(callee, state))) ||
      (callee?.type === 'MemberExpression' &&
        !callee.computed &&
        identifierName(callee.property) === 'useCallback' &&
        identifierName(unwrapExpression(callee.object)) === 'React')
    if (!isUseCallback) {
      break
    }
    node = unwrapExpression(node.arguments[0])
  }
  return node
}

function unwrapParam(param) {
  return param?.type === 'AssignmentPattern' ? param.left : param
}

function isIdentitySelector(selector) {
  const parameter = unwrapParam(functionNode(selector)?.params[0])
  if (parameter?.type !== 'Identifier') {
    return false
  }
  return returnedExpressions(selector).some((raw) => {
    const expression = unwrapExpression(raw)
    return expression?.type === 'Identifier' && expression.name === parameter.name
  })
}

// Project-local zustand hooks follow the use<Name>Store convention; React's
// useSyncExternalStore matches that shape but is not a store subscription.
const STORE_HOOK_NAME = /^use[A-Z][A-Za-z0-9]*Store$/
const NON_STORE_HOOKS = new Set(['useSyncExternalStore'])

function isLocalModuleSource(source) {
  return typeof source === 'string' && (source.startsWith('.') || source.startsWith('@/'))
}

/** Module scope only: a component-local helper must not shadow a same-named import. */
function isModuleScope(node) {
  const parent = node.parent
  return (
    parent?.type === 'Program' ||
    (parent?.type === 'ExportNamedDeclaration' && parent.parent?.type === 'Program')
  )
}

/** Resolve the binding at the use site, including nested lexical shadows. */
function variableFor(node, state) {
  const name = identifierName(node)
  for (let scope = name && state.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name)
    if (variable) {
      return variable
    }
  }
  return null
}

/** Inline function (incl. casts/useCallback), module-scope function, or immutable const alias. */
function resolveSelector(rawArgument, state, seen = new Set()) {
  const argument = unwrapCallback(rawArgument, state)
  if (functionNode(argument)) {
    return argument
  }
  if (argument?.type !== 'Identifier' || seen.has(argument)) {
    return null
  }
  const variable = variableFor(argument, state)
  if (!variable || variable.defs.length !== 1) {
    return null
  }
  const definition = variable.defs[0]
  const declaration = definition?.node
  if (
    definition?.type === 'FunctionName' &&
    declaration.type === 'FunctionDeclaration' &&
    isModuleScope(declaration)
  ) {
    return declaration
  }
  if (
    definition?.type === 'Variable' &&
    declaration.type === 'VariableDeclarator' &&
    declaration.parent?.kind === 'const' &&
    declaration.init
  ) {
    seen.add(argument)
    return resolveSelector(declaration.init, state, seen)
  }
  return null
}

const ANALYSIS_HELPERS = { resolveSelector, returnedExpressions, variableFor }

function createRuleState(sourceCode, filename) {
  return {
    appStoreHooks: new Set(),
    shallowHooks: new Set(),
    shallowFns: new Set(),
    callbackHooks: new Set(),
    keyHookSpecsByVar: new Map(),
    hookNames: new Set(),
    sourceCode,
    filename,
    deferredCalls: []
  }
}

function recordImports(node, state) {
  const source = node.source?.value
  for (const specifier of node.specifiers) {
    if (specifier.type !== 'ImportSpecifier') {
      continue
    }
    const imported = identifierName(specifier.imported)
    const isShallowSource = ZUSTAND_SHALLOW_SOURCES.has(source) || isLocalShallowSource(source)
    const shallow = imported === 'useShallow' && isShallowSource
    const shallowFn = imported === 'shallow' && isShallowSource
    const isCallback = imported === 'useCallback' && source === 'react'
    const keyHookSpec =
      imported &&
      Object.hasOwn(STORE_KEY_HOOK_SPECS, imported) &&
      isStoreKeyHooksSource(source, state.filename)
        ? STORE_KEY_HOOK_SPECS[imported]
        : null
    // useAppStore is the app store wherever it is re-exported from; sibling
    // stores are trusted by naming convention only when they come from this codebase.
    const store =
      STORE_HOOK_NAME.test(imported ?? '') &&
      !NON_STORE_HOOKS.has(imported) &&
      (imported === 'useAppStore' || isLocalModuleSource(source))
    // Why: getScope builds the whole scope tree, so only resolve bindings this rule tracks.
    const variable =
      shallow || shallowFn || isCallback || keyHookSpec || store
        ? variableFor(specifier.local, state)
        : null
    if (!variable) {
      continue
    }
    state.hookNames.add(specifier.local.name)
    if (shallow) {
      state.shallowHooks.add(variable)
    } else if (shallowFn) {
      state.shallowFns.add(variable)
    } else if (isCallback) {
      state.callbackHooks.add(variable)
    } else if (keyHookSpec) {
      state.keyHookSpecsByVar.set(variable, keyHookSpec)
    } else {
      state.appStoreHooks.add(variable)
    }
  }
}

function isAppStoreCall(node, state) {
  return (
    node.callee.type === 'Identifier' &&
    state.hookNames.has(node.callee.name) &&
    state.appStoreHooks.has(variableFor(node.callee, state)) &&
    node.optional !== true
  )
}

function keyHookSpecForCall(node, state) {
  if (
    node.callee.type !== 'Identifier' ||
    !state.hookNames.has(node.callee.name) ||
    node.optional
  ) {
    return null
  }
  return state.keyHookSpecsByVar.get(variableFor(node.callee, state)) ?? null
}

function isShallowFnArg(rawArg, state) {
  const arg = unwrapExpression(rawArg)
  return (
    arg?.type === 'Identifier' &&
    state.hookNames.has(arg.name) &&
    state.shallowFns.has(variableFor(arg, state))
  )
}

const eqClass = (objIs, sh, nil, falsy) => ({
  canBeObjectIs: objIs,
  canBeShallow: sh,
  canBeNullish: nil,
  canBeNonNullishFalsy: falsy
})

function classifyEqualityArgRaw(rawArg, state, seen = new Set()) {
  const arg = unwrapExpression(rawArg)
  if (!arg || isNullishExpression(arg, state.sourceCode)) {
    return eqClass(false, false, true, false)
  }
  if (isExplicitObjectIs(arg, state.sourceCode)) {
    return eqClass(true, false, false, false)
  }
  if (isShallowFnArg(arg, state)) {
    return eqClass(false, true, false, false)
  }
  if (arg.type === 'Literal' && !arg.value) {
    return eqClass(false, false, false, true)
  }
  if (arg.type === 'Identifier' && !seen.has(arg)) {
    const init = resolveConstInit(arg, state)
    if (init) {
      seen.add(arg)
      return classifyEqualityArgRaw(init, state, seen)
    }
  }
  if (arg.type === 'ConditionalExpression') {
    const a = classifyEqualityArgRaw(arg.consequent, state, new Set(seen))
    const b = classifyEqualityArgRaw(arg.alternate, state, new Set(seen))
    return eqClass(
      a.canBeObjectIs || b.canBeObjectIs,
      a.canBeShallow || b.canBeShallow,
      a.canBeNullish || b.canBeNullish,
      a.canBeNonNullishFalsy || b.canBeNonNullishFalsy
    )
  }
  if (arg.type === 'LogicalExpression') {
    const right = classifyEqualityArgRaw(arg.right, state, new Set(seen))
    if (arg.operator === '&&') {
      return eqClass(right.canBeObjectIs, right.canBeShallow, right.canBeNullish, true)
    }
    const left = classifyEqualityArgRaw(arg.left, state, new Set(seen))
    if (arg.operator === '||') {
      // `||` consumes both nullish and non-nullish falsy values on the LHS.
      return eqClass(
        left.canBeObjectIs || right.canBeObjectIs,
        left.canBeShallow || right.canBeShallow,
        right.canBeNullish,
        right.canBeNonNullishFalsy
      )
    }
    // `??` consumes only nullish values on the LHS; non-nullish falsy (e.g. `false`) survives.
    return eqClass(
      left.canBeObjectIs || right.canBeObjectIs,
      left.canBeShallow || right.canBeShallow,
      right.canBeNullish,
      left.canBeNonNullishFalsy || right.canBeNonNullishFalsy
    )
  }
  return eqClass(false, false, false, false)
}

function classifyEqualityArg(rawArg, state) {
  const raw = classifyEqualityArgRaw(rawArg, state)
  return {
    canBeObjectIs: raw.canBeObjectIs || raw.canBeNullish || raw.canBeNonNullishFalsy,
    canBeShallow: raw.canBeShallow
  }
}

function requireSelectorRule(sourceCode, filename) {
  const state = createRuleState(sourceCode, filename)
  return {
    ImportDeclaration(node) {
      recordImports(node, state)
    },
    CallExpression(node) {
      if (isAppStoreCall(node, state) && node.arguments.length === 0) {
        this.report({
          node,
          message:
            'Pass a selector to useAppStore so the component does not rerender for every store write.'
        })
      }
    }
  }
}

// Judge at Program:exit so selectors declared after call sites resolve.
function deferredSelectorRule(sourceCode, filename, inspect) {
  const state = createRuleState(sourceCode, filename)
  return {
    ImportDeclaration(node) {
      recordImports(node, state)
    },
    CallExpression(node) {
      if (isAppStoreCall(node, state) || keyHookSpecForCall(node, state)) {
        state.deferredCalls.push(node)
      }
    },
    'Program:exit'() {
      for (const node of state.deferredCalls) {
        const keyHookSpec = keyHookSpecForCall(node, state)
        let entry
        if (keyHookSpec) {
          const selectorArg = node.arguments[keyHookSpec.selectorIndex]
          if (!selectorArg) {
            entry = {
              node,
              keyHookSpec,
              selector: null,
              shallow: false,
              canBeObjectIs: true,
              state
            }
          } else if (keyHookSpec.equalityIndex === null) {
            const { selector: unwrapped, shallow } = unwrapShallowSelector(selectorArg, state)
            entry = {
              node,
              keyHookSpec,
              selector: resolveSelector(unwrapped, state),
              shallow,
              canBeObjectIs: !shallow,
              state
            }
          } else {
            const eqArg = node.arguments[keyHookSpec.equalityIndex]
            const { canBeObjectIs, canBeShallow } = classifyEqualityArg(eqArg, state)
            entry = {
              node,
              keyHookSpec,
              selector: resolveSelector(selectorArg, state),
              shallow: canBeShallow,
              canBeObjectIs,
              state
            }
          }
        } else {
          const { selector: argument, shallow } = unwrapShallowSelector(node.arguments[0], state)
          entry = {
            node,
            keyHookSpec: null,
            selector: resolveSelector(argument, state),
            shallow,
            canBeObjectIs: !shallow,
            state
          }
        }
        const reports = inspect(entry)
        for (const report of [reports].flat()) {
          if (report) {
            this.report(report)
          }
        }
      }
    }
  }
}

function noIdentitySelectorRule(sourceCode, filename) {
  return deferredSelectorRule(sourceCode, filename, ({ keyHookSpec, selector }) =>
    !keyHookSpec && isIdentitySelector(selector)
      ? {
          node: selector,
          message:
            'Select the smallest required fields instead of subscribing to the entire app store.'
        }
      : null
  )
}

function isModuleLevelSelector(selector) {
  if (!selector) {
    return false
  }
  if (isModuleScope(selector)) {
    return true
  }
  return (
    selector.parent?.type === 'VariableDeclarator' &&
    selector.parent.parent &&
    isModuleScope(selector.parent.parent)
  )
}

function noFreshSelectorResultRule(sourceCode, filename) {
  return deferredSelectorRule(
    sourceCode,
    filename,
    ({ keyHookSpec, selector, canBeObjectIs, state }) => {
      if (!canBeObjectIs || !selector) {
        return null
      }
      // Check cache writes on the original returned binding BEFORE helper expansion so
      // `const ids = idsOf(s.repos); cached = { ids }; return ids` is recognized as memoized,
      // while uncached/conditional branches like `if (!s.repos.length) return []` still flag.
      const cachedWrites = isModuleLevelSelector(selector)
        ? cachedVarWriteIndices(selector, state, variableFor)
        : null
      const uncachedReturns = returnedExpressions(selector).filter(
        (expression) =>
          !isReturnPrecededByCacheWrite(expression, selector, cachedWrites, state, variableFor)
      )
      const returns = uncachedReturns.flatMap((expression) =>
        expandThroughNamedHelper(expression, selector, state, ANALYSIS_HELPERS)
      )
      const freshResult = returns.find(({ expr, owner }) =>
        allocates(expr, false, owner, state, ANALYSIS_HELPERS)
      )
      if (!freshResult) {
        return null
      }
      return {
        node: freshResult.expr,
        message:
          keyHookSpec?.equalityIndex != null
            ? "This selector returns a fresh reference on every subscribed-key write; return a primitive/stable value or pass `shallow` from '@/store/shallow'."
            : 'This selector returns a fresh reference on every store write; select a stable field, cache the result, or use useShallow.'
      }
    }
  )
}

function noWholeHotMapSelectorRule(sourceCode, filename) {
  return deferredSelectorRule(sourceCode, filename, (entry) =>
    inspectWholeHotMapSelector(entry, { returnedExpressions, variableFor })
  )
}

function noNestedFreshUnderShallowRule(sourceCode, filename) {
  return deferredSelectorRule(sourceCode, filename, ({ selector, shallow, state }) => {
    if (!shallow || !selector) {
      return null
    }
    const nestedFresh = returnedExpressions(selector)
      .flatMap((expression) =>
        expandThroughNamedHelper(expression, selector, state, ANALYSIS_HELPERS)
      )
      .flatMap(({ expr, owner }) => nestedFreshValues(expr, owner, state, ANALYSIS_HELPERS))
      .flatMap(({ expr, owner }) => expandThroughNamedHelper(expr, owner, state, ANALYSIS_HELPERS))
      .find(({ expr, owner }) => allocates(expr, false, owner, state, ANALYSIS_HELPERS))
    return nestedFresh
      ? {
          node: nestedFresh.expr,
          message:
            'useShallow compares only one level deep, so this nested fresh reference changes on every store write and defeats the memo; project the primitives the component actually renders.'
        }
      : null
  })
}

// Skip JS AST deserialization in files that cannot name a store hook.
const STORE_HOOK_TEXT = /use[A-Z][A-Za-z0-9]*Store/

function bindContext(createVisitors) {
  return (context) => {
    if (!STORE_HOOK_TEXT.test(context.sourceCode.text) && !context.sourceCode.text.includes('\\')) {
      return {}
    }
    if (
      createVisitors === noWholeHotMapSelectorRule &&
      /\.(?:test|spec)\.[^/\\]+$/.test(context.filename)
    ) {
      return {}
    }
    const visitors = createVisitors(context.sourceCode, context.filename)
    for (const [nodeType, visit] of Object.entries(visitors)) {
      visitors[nodeType] = visit.bind(context)
    }
    return visitors
  }
}

export default {
  meta: { name: 'app-store-performance' },
  rules: {
    'require-selector': { create: bindContext(requireSelectorRule) },
    'no-identity-selector': { create: bindContext(noIdentitySelectorRule) },
    'no-fresh-selector-result': { create: bindContext(noFreshSelectorResultRule) },
    'no-whole-hot-map-selector': { create: bindContext(noWholeHotMapSelectorRule) },
    'no-nested-fresh-under-shallow': { create: bindContext(noNestedFreshUnderShallowRule) },
    'no-zustand-shallow': { create: createNoZustandShallowRule },
    'no-action-selector': { create: createNoActionSelectorRule },
    'no-full-state-spread-in-set': { create: createNoFullStateSpreadInSetRule },
    'prefer-key-scoped-selector': { create: createPreferKeyScopedSelectorRule }
  }
}
