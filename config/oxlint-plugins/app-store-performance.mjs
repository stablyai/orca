import { createNoActionSelectorRule } from './app-store-action-rule.mjs'
import {
  allocates,
  expandThroughNamedHelper,
  nestedFreshValues
} from './app-store-freshness-analysis.mjs'
import { createNoFullStateSpreadInSetRule } from './app-store-full-spread-rule.mjs'
import { inspectWholeHotMapSelector } from './app-store-hot-map-rule.mjs'
import {
  createPreferKeyScopedSelectorRule,
  isObjectIsExpression,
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

function unwrapShallowSelector(rawSelector, state) {
  const selector = unwrapExpression(rawSelector)
  if (
    selector?.type === 'CallExpression' &&
    selector.callee.type === 'Identifier' &&
    state.hookNames.has(selector.callee.name) &&
    state.shallowHooks.has(variableFor(selector.callee, state))
  ) {
    return { selector: selector.arguments[0], shallow: true }
  }
  return { selector, shallow: false }
}

function unwrapCallback(rawNode, state) {
  let node = unwrapExpression(rawNode)
  while (node?.type === 'CallExpression' && node.arguments.length >= 1) {
    const callee = unwrapExpression(node.callee)
    const isUseCallback =
      (callee?.type === 'Identifier' &&
        callee.name === 'useCallback' &&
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

/** Inline function (incl. casts/useCallback), or a module-scope selector referenced by its lexical binding. */
function resolveSelector(rawArgument, state) {
  const argument = unwrapCallback(rawArgument, state)
  if (functionNode(argument)) {
    return argument
  }
  const definition = variableFor(argument, state)?.defs[0]
  const declaration = definition?.node
  if (
    definition?.type === 'FunctionName' &&
    declaration.type === 'FunctionDeclaration' &&
    isModuleScope(declaration)
  ) {
    return declaration
  }
  return definition?.type === 'Variable' &&
    declaration.type === 'VariableDeclarator' &&
    isModuleScope(declaration.parent)
    ? functionNode(unwrapExpression(declaration.init))
    : null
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

function classifyEqualityArg(rawArg, state) {
  const arg = unwrapExpression(rawArg)
  if (!arg || isObjectIsExpression(arg, state.sourceCode)) {
    return { canBeObjectIs: true, canBeShallow: false }
  }
  if (arg.type === 'ConditionalExpression') {
    const a = classifyEqualityArg(arg.consequent, state)
    const b = classifyEqualityArg(arg.alternate, state)
    return {
      canBeObjectIs: a.canBeObjectIs || b.canBeObjectIs,
      canBeShallow: a.canBeShallow || b.canBeShallow
    }
  }
  if (arg.type === 'LogicalExpression') {
    const right = classifyEqualityArg(arg.right, state)
    if (arg.operator === '&&') {
      return { canBeObjectIs: true, canBeShallow: right.canBeShallow }
    }
    const left = classifyEqualityArg(arg.left, state)
    return {
      canBeObjectIs: left.canBeObjectIs || right.canBeObjectIs,
      canBeShallow: left.canBeShallow || right.canBeShallow
    }
  }
  if (isShallowFnArg(arg, state)) {
    return { canBeObjectIs: false, canBeShallow: true }
  }
  return { canBeObjectIs: false, canBeShallow: false }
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
      const returns = returnedExpressions(selector).flatMap((expression) =>
        expandThroughNamedHelper(expression, state, ANALYSIS_HELPERS)
      )
      // Module-scope selectors may hold a module-level memo cache (`if (hit) return cached; ... return next`),
      // so require every return branch to allocate; inline selectors flag any allocating branch.
      const moduleScoped = isModuleLevelSelector(selector)
      const freshResult = moduleScoped
        ? returns.length > 0 &&
          returns.every((expression) =>
            allocates(expression, true, selector, state, ANALYSIS_HELPERS)
          )
          ? returns[0]
          : null
        : returns.find((expression) =>
            allocates(expression, false, selector, state, ANALYSIS_HELPERS)
          )
      if (!freshResult) {
        return null
      }
      return {
        node: freshResult,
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
      .flatMap((expression) => expandThroughNamedHelper(expression, state, ANALYSIS_HELPERS))
      .flatMap((expression) => nestedFreshValues(expression, selector, state, ANALYSIS_HELPERS))
      .flatMap((expression) => expandThroughNamedHelper(expression, state, ANALYSIS_HELPERS))
      .find((expression) => allocates(expression, false, selector, state, ANALYSIS_HELPERS))
    return nestedFresh
      ? {
          node: nestedFresh,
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
