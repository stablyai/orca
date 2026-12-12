import { createNoActionSelectorRule } from './app-store-action-rule.mjs'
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
const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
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

function unwrapShallowSelector(selector, state) {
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

// Inline selectors flag ANY allocating branch; delegated helpers require EVERY branch so cache.get(k) ?? build(state) remains valid.
function allocates(rawExpression, everyBranch) {
  const expression = unwrapExpression(rawExpression)
  const branches =
    expression?.type === 'ConditionalExpression'
      ? [expression.consequent, expression.alternate]
      : expression?.type === 'LogicalExpression'
        ? [expression.left, expression.right]
        : null
  if (branches) {
    return everyBranch
      ? branches.every((branch) => allocates(branch, true))
      : branches.some((branch) => allocates(branch, false))
  }
  if (
    expression?.type === 'ArrayExpression' ||
    expression?.type === 'ObjectExpression' ||
    expression?.type === 'NewExpression'
  ) {
    return true
  }
  if (expression?.type !== 'CallExpression') {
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

function isAllocatingExpression(expression) {
  return allocates(expression, false)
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

/** Inline function, or a module-scope selector referenced by its lexical binding. */
function resolveSelector(argument, state) {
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
    ? functionNode(declaration.init)
    : null
}

// Inspect one delegated module helper hop to catch hidden allocations; leave unresolved helpers alone.
function expandThroughNamedHelper(rawExpression, state) {
  const expression = unwrapExpression(rawExpression)
  const callee = expression?.type === 'CallExpression' ? unwrapExpression(expression.callee) : null
  const helper = callee?.type === 'Identifier' ? resolveSelector(callee, state) : undefined
  const returned = helper ? returnedExpressions(helper) : []
  return returned.length > 0 && returned.every((entry) => allocates(entry, true))
    ? returned
    : [expression]
}

function createRuleState(sourceCode, filename) {
  return {
    appStoreHooks: new Set(),
    shallowHooks: new Set(),
    shallowFns: new Set(),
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
      shallow || shallowFn || keyHookSpec || store ? variableFor(specifier.local, state) : null
    if (!variable) {
      continue
    }
    state.hookNames.add(specifier.local.name)
    if (shallow) {
      state.shallowHooks.add(variable)
    } else if (shallowFn) {
      state.shallowFns.add(variable)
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
              hasCustomEquality: false,
              state
            }
          } else if (keyHookSpec.equalityIndex === null) {
            const { selector: unwrapped, shallow } = unwrapShallowSelector(selectorArg, state)
            entry = {
              node,
              keyHookSpec,
              selector: resolveSelector(unwrapped, state),
              shallow,
              hasCustomEquality: shallow,
              state
            }
          } else {
            const eqArg = node.arguments[keyHookSpec.equalityIndex]
            const shallow = isShallowFnArg(eqArg, state)
            const hasCustomEquality = shallow || !isObjectIsExpression(eqArg, state.sourceCode)
            entry = {
              node,
              keyHookSpec,
              selector: resolveSelector(selectorArg, state),
              shallow,
              hasCustomEquality,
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
            hasCustomEquality: shallow,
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

function noFreshSelectorResultRule(sourceCode, filename) {
  return deferredSelectorRule(
    sourceCode,
    filename,
    ({ keyHookSpec, selector, shallow, hasCustomEquality, state }) => {
      if (shallow || hasCustomEquality || !selector) {
        return null
      }
      const freshResult = returnedExpressions(selector)
        .flatMap((expression) => expandThroughNamedHelper(expression, state))
        .find(isAllocatingExpression)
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

/** useShallow compares one level deep, so a fresh reference nested inside its result never matches. */
function nestedFreshValues(rawExpression, state) {
  const expression = unwrapExpression(rawExpression)
  if (!expression) {
    return []
  }
  if (expression.type === 'ConditionalExpression') {
    return [
      ...nestedFreshValues(expression.consequent, state),
      ...nestedFreshValues(expression.alternate, state)
    ]
  }
  if (expression.type === 'LogicalExpression') {
    return [
      ...nestedFreshValues(expression.left, state),
      ...nestedFreshValues(expression.right, state)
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
    if (method === 'map' || method === 'flatMap') {
      const mapper = resolveSelector(unwrapExpression(expression.arguments[0]), state)
      if (mapper) {
        const mapped = returnedExpressions(mapper)
        // flatMap flattens one array level: `flatMap(x => [x.id])` yields flat elements, while `flatMap(x => [{ id: x.id }])` still allocates per element.
        return method === 'flatMap'
          ? mapped.flatMap((expr) => nestedFreshValues(expr, state))
          : mapped
      }
    }
  }
  return []
}

function noNestedFreshUnderShallowRule(sourceCode, filename) {
  return deferredSelectorRule(sourceCode, filename, ({ selector, shallow, state }) => {
    if (!shallow || !selector) {
      return null
    }
    const nestedFresh = returnedExpressions(selector)
      .flatMap((expression) => expandThroughNamedHelper(expression, state))
      .flatMap((expression) => nestedFreshValues(expression, state))
      .flatMap((expression) => expandThroughNamedHelper(expression, state))
      .find(isAllocatingExpression)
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
