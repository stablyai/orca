import { APP_STORE_ACTION_KEYS } from './app-store-action-keys.mjs'
import {
  isStoreKeyHooksSource,
  resolveStaticStringValue,
  STORE_KEY_HOOK_SPECS
} from './app-store-key-hooks-rules.mjs'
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

function unwrapExpression(node) {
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

function staticStringValue(rawNode) {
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

function propertyName(node) {
  if (node?.type !== 'MemberExpression') {
    return null
  }
  return node.computed ? staticStringValue(node.property) : identifierName(node.property)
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

function hasExternalWrite(variable) {
  return variable.references.some((ref) => ref.isWrite() && !ref.init)
}

function resolveSelector(argument, sourceCode) {
  const unwrapped = unwrapExpression(argument)
  if (functionNode(unwrapped)) {
    return unwrapped
  }
  const variable = variableFor(unwrapped, sourceCode)
  if (!variable || variable.defs.length !== 1 || hasExternalWrite(variable)) {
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
  return definition?.type === 'Variable' &&
    declaration.type === 'VariableDeclarator' &&
    declaration.parent?.kind === 'const' &&
    isModuleScope(declaration.parent)
    ? functionNode(unwrapExpression(declaration.init))
    : null
}

/** Only match demonstrably static single-return selectors so branching reactive selectors are never flagged. */
function staticReturnedExpression(selector) {
  if (!functionNode(selector) || selector.params.length !== 1) {
    return null
  }
  if (selector.body.type !== 'BlockStatement') {
    return unwrapExpression(selector.body)
  }
  const statements = selector.body.body
  if (
    statements.length === 1 &&
    statements[0].type === 'ReturnStatement' &&
    statements[0].argument
  ) {
    return unwrapExpression(statements[0].argument)
  }
  return null
}

function stateMemberActionKey(rawExpression, selector, sourceCode) {
  const expression = unwrapExpression(rawExpression)
  const param = selector.params[0]
  if (!param) {
    return null
  }
  if (expression?.type === 'MemberExpression' && param.type === 'Identifier') {
    const prop = propertyName(expression)
    const obj = unwrapExpression(expression.object)
    if (
      prop &&
      APP_STORE_ACTION_KEYS.has(prop) &&
      obj?.type === 'Identifier' &&
      variableFor(obj, sourceCode) === variableFor(param, sourceCode)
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
    const key = prop
      ? prop.computed
        ? staticStringValue(prop.key)
        : (identifierName(prop.key) ?? staticStringValue(prop.key))
      : null
    return key && APP_STORE_ACTION_KEYS.has(key) ? key : null
  }
  return null
}

function isActionOnlyExpression(rawExpression, selector, sourceCode) {
  const expression = unwrapExpression(rawExpression)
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
        prop.kind === 'init' &&
        (!prop.computed || staticStringValue(prop.key) !== null) &&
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

const USE_APP_STORE_TEXT = /\buseAppStore(?:Keys?[23]?(?:When)?)?\b/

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
  const keyHookSpecsByVar = new Map()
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
        const keyHookSpec =
          imported &&
          Object.hasOwn(STORE_KEY_HOOK_SPECS, imported) &&
          isStoreKeyHooksSource(source, context.filename)
            ? STORE_KEY_HOOK_SPECS[imported]
            : null
        if (!isAppStore && !isShallow && !keyHookSpec) {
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
          keyHookSpecsByVar.set(variable, keyHookSpec)
        }
      }
    },
    CallExpression(node) {
      if (node.optional !== true && node.arguments.length >= 1) {
        const callee = unwrapExpression(node.callee)
        if (callee?.type === 'Identifier') {
          deferredCalls.push({ node, callee })
        }
      }
    },
    'Program:exit'() {
      if (appStoreVars.size === 0 && keyHookSpecsByVar.size === 0) {
        return
      }
      for (const { node, callee } of deferredCalls) {
        if (!trackedNames.has(callee.name)) {
          continue
        }
        const calleeVar = variableFor(callee, sourceCode)
        const keyHookSpec = keyHookSpecsByVar.get(calleeVar)
        if (keyHookSpec) {
          for (const keyIndex of keyHookSpec.keyIndices) {
            const keyArg = node.arguments[keyIndex]
            const key = resolveStaticStringValue(keyArg, sourceCode)
            if (key && APP_STORE_ACTION_KEYS.has(key)) {
              context.report({ node: keyArg, message: NO_ACTION_SELECTOR_MESSAGE })
            }
          }
          continue
        }
        if (!appStoreVars.has(calleeVar)) {
          continue
        }
        let arg = unwrapExpression(node.arguments[0])
        if (arg?.type === 'CallExpression' && arg.arguments.length >= 1) {
          const argCallee = unwrapExpression(arg.callee)
          if (
            argCallee?.type === 'Identifier' &&
            trackedNames.has(argCallee.name) &&
            shallowVars.has(variableFor(argCallee, sourceCode))
          ) {
            arg = arg.arguments[0]
          }
        }
        const selector = resolveSelector(arg, sourceCode)
        if (!selector) {
          continue
        }
        const returned = staticReturnedExpression(selector)
        if (returned && isActionOnlyExpression(returned, selector, sourceCode)) {
          context.report({ node, message: NO_ACTION_SELECTOR_MESSAGE })
        }
      }
    }
  }
}
