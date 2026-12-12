import { APP_STORE_ACTION_KEYS } from './app-store-action-keys.mjs'
import { isLocalShallowSource } from './app-store-shallow-rule.mjs'

const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
])

const NO_ACTION_SELECTOR_MESSAGE =
  "Do not subscribe to static useAppStore action(s) through a selector; use `appStoreActions` from '@/store/actions' (or `useAppStore.getState()` in handlers/effects) so React does not register an unnecessary store listener."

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

function isModuleScope(node) {
  const parent = node.parent
  return (
    parent?.type === 'Program' ||
    (parent?.type === 'ExportNamedDeclaration' && parent.parent?.type === 'Program')
  )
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

function resolveSelector(argument, sourceCode) {
  if (functionNode(argument)) {
    return argument
  }
  const definition = variableFor(argument, sourceCode)?.defs[0]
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

function stateMemberActionKey(expression, selector, sourceCode) {
  const param = selector.params[0]
  if (!param) {
    return null
  }
  if (expression?.type === 'MemberExpression' && param.type === 'Identifier') {
    const prop = propertyName(expression)
    if (
      prop &&
      APP_STORE_ACTION_KEYS.has(prop) &&
      expression.object?.type === 'Identifier' &&
      variableFor(expression.object, sourceCode) === variableFor(param, sourceCode)
    ) {
      return prop
    }
    return null
  }
  if (expression?.type === 'Identifier' && param.type === 'ObjectPattern') {
    const targetVar = variableFor(expression, sourceCode)
    if (!targetVar) {
      return null
    }
    const prop = param.properties.find(
      (entry) => entry.type === 'Property' && targetVar.identifiers.includes(entry.value)
    )
    const key = prop && !prop.computed ? identifierName(prop.key) : null
    return key && APP_STORE_ACTION_KEYS.has(key) ? key : null
  }
  return null
}

function isActionOnlyExpression(expression, selector, sourceCode) {
  if (!expression) {
    return false
  }
  if (stateMemberActionKey(expression, selector, sourceCode) !== null) {
    return true
  }
  if (expression.type === 'ObjectExpression' && expression.properties.length > 0) {
    return expression.properties.every(
      (prop) =>
        prop.type === 'Property' &&
        !prop.computed &&
        stateMemberActionKey(prop.value, selector, sourceCode) !== null
    )
  }
  if (expression.type === 'ArrayExpression' && expression.elements.length > 0) {
    return expression.elements.every(
      (el) => el !== null && stateMemberActionKey(el, selector, sourceCode) !== null
    )
  }
  return false
}

const USE_APP_STORE_TEXT = /\buseAppStore\b/

export function createNoActionSelectorRule(context) {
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
  const trackedNames = new Set()
  const deferredCalls = []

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
        if (!isAppStore && !isShallow) {
          continue
        }
        const variable = variableFor(specifier.local, sourceCode)
        if (!variable) {
          continue
        }
        trackedNames.add(specifier.local.name)
        if (isAppStore) {
          appStoreVars.add(variable)
        } else {
          shallowVars.add(variable)
        }
      }
    },
    CallExpression(node) {
      if (
        node.callee.type === 'Identifier' &&
        trackedNames.has(node.callee.name) &&
        appStoreVars.has(variableFor(node.callee, sourceCode)) &&
        node.optional !== true &&
        node.arguments.length >= 1
      ) {
        deferredCalls.push(node)
      }
    },
    'Program:exit'() {
      for (const node of deferredCalls) {
        let arg = node.arguments[0]
        if (
          arg?.type === 'CallExpression' &&
          arg.callee.type === 'Identifier' &&
          trackedNames.has(arg.callee.name) &&
          shallowVars.has(variableFor(arg.callee, sourceCode))
        ) {
          arg = arg.arguments[0]
        }
        const selector = resolveSelector(arg, sourceCode)
        if (!selector) {
          continue
        }
        const returns = returnedExpressions(selector)
        if (
          returns.length > 0 &&
          returns.every((expr) => isActionOnlyExpression(expr, selector, sourceCode))
        ) {
          context.report({ node, message: NO_ACTION_SELECTOR_MESSAGE })
        }
      }
    }
  }
}
