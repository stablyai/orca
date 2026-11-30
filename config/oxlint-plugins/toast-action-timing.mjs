// A toast with a button gets its timing from actionToast (src/renderer/src/lib/toast/action-toast.ts):
// errors and data-recovery offers stay, other buttons get 6 s. A direct sonner call would get the 4 s default.

const TIMED_METHODS = new Set(['success', 'info', 'warning', 'error', 'message'])
const BUTTON_KEYS = new Set(['action', 'cancel'])

function propertyKey(property) {
  if (property.type !== 'Property' || property.computed) {
    return null
  }
  if (property.key.type === 'Identifier') {
    return property.key.name
  }
  return property.key.type === 'Literal' ? String(property.key.value) : null
}

function isUndefined(node) {
  return node?.type === 'Identifier' && node.name === 'undefined'
}

function isInfinity(node) {
  if (node?.type === 'Identifier') {
    return node.name === 'Infinity'
  }
  return (
    node?.type === 'MemberExpression' &&
    node.object.type === 'Identifier' &&
    node.object.name === 'Number' &&
    node.property.type === 'Identifier' &&
    node.property.name === 'POSITIVE_INFINITY'
  )
}

// Return values of a function body, skipping nested functions.
function returnedValues(fn) {
  if (fn.body?.type !== 'BlockStatement') {
    return fn.body ? [fn.body] : []
  }
  const values = []
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') {
      return
    }
    if (node.type === 'ReturnStatement') {
      if (node.argument) {
        values.push(node.argument)
      }
      return
    }
    if (/Function/.test(node.type)) {
      return
    }
    for (const key of Object.keys(node)) {
      if (key === 'parent') {
        continue
      }
      const child = node[key]
      if (Array.isArray(child)) {
        child.forEach(visit)
      } else if (child && typeof child === 'object') {
        visit(child)
      }
    }
  }
  fn.body.body.forEach(visit)
  return values
}

function createRequireActionToastRule(context) {
  // Empty visitors avoid JS AST deserialization for files that never import sonner.
  if (!context.sourceCode.text.includes('sonner')) {
    return {}
  }
  const toastNames = new Set()
  const bindings = new Map()
  const calls = []

  const bind = (name, value) => {
    const values = bindings.get(name) ?? []
    values.push(value)
    bindings.set(name, values)
  }

  // Every object literal the options may evaluate to, through branches, spreads and same-file bindings.
  const objectShapes = (root) => {
    const shapes = []
    const seen = new Set()
    const resolve = (node) => {
      if (!node || seen.has(node)) {
        return
      }
      seen.add(node)
      switch (node.type) {
        case 'ObjectExpression':
          shapes.push(node)
          for (const property of node.properties) {
            if (property.type === 'SpreadElement') {
              resolve(property.argument)
            }
          }
          return
        case 'ConditionalExpression':
          resolve(node.consequent)
          resolve(node.alternate)
          return
        case 'LogicalExpression':
          resolve(node.left)
          resolve(node.right)
          return
        case 'TSAsExpression':
        case 'TSSatisfiesExpression':
        case 'TSNonNullExpression':
        case 'ParenthesizedExpression':
          resolve(node.expression)
          return
        case 'Identifier':
          for (const value of bindings.get(node.name) ?? []) {
            resolve(value)
          }
          return
        case 'CallExpression':
          if (node.callee.type === 'Identifier') {
            for (const value of bindings.get(node.callee.name) ?? []) {
              if (/Function/.test(value.type)) {
                returnedValues(value).forEach(resolve)
              }
            }
          }
          break
        default:
          break
      }
    }
    resolve(root)
    return shapes
  }

  // True only when every branch the options can take sets duration: Infinity.
  const alwaysStaysOpen = (node, seen = new Set()) => {
    if (!node || seen.has(node)) {
      return false
    }
    seen.add(node)
    switch (node.type) {
      case 'ObjectExpression':
        return node.properties.some((property) =>
          property.type === 'SpreadElement'
            ? alwaysStaysOpen(property.argument, seen)
            : propertyKey(property) === 'duration' && isInfinity(property.value)
        )
      case 'ConditionalExpression':
        return alwaysStaysOpen(node.consequent, seen) && alwaysStaysOpen(node.alternate, seen)
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression':
        return alwaysStaysOpen(node.expression, seen)
      case 'Identifier': {
        const values = bindings.get(node.name) ?? []
        return values.length > 0 && values.every((value) => alwaysStaysOpen(value, seen))
      }
      default:
        return false
    }
  }

  return {
    ImportDeclaration(node) {
      if (node.source.value !== 'sonner') {
        return
      }
      for (const specifier of node.specifiers) {
        const imported = specifier.imported?.name ?? specifier.imported?.value
        if (specifier.type === 'ImportSpecifier' && imported === 'toast') {
          toastNames.add(specifier.local.name)
        }
      }
    },
    VariableDeclarator(node) {
      if (node.id.type === 'Identifier' && node.init) {
        bind(node.id.name, node.init)
      }
    },
    FunctionDeclaration(node) {
      if (node.id) {
        bind(node.id.name, node)
      }
    },
    CallExpression(node) {
      const callee = node.callee
      const direct = callee.type === 'Identifier' && toastNames.has(callee.name)
      const method =
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.object.type === 'Identifier' &&
        toastNames.has(callee.object.name) &&
        TIMED_METHODS.has(callee.property.name)
      if ((direct || method) && node.arguments[1]) {
        calls.push(node)
      }
    },
    'Program:exit'() {
      for (const call of calls) {
        const properties = objectShapes(call.arguments[1]).flatMap((shape) => shape.properties)
        const hasButton = properties.some(
          (property) => BUTTON_KEYS.has(propertyKey(property)) && !isUndefined(property.value)
        )
        if (hasButton && !alwaysStaysOpen(call.arguments[1])) {
          context.report({
            node: call,
            message:
              "A toast with a button must use actionToast from '@/lib/toast/action-toast' (errors stay, others close after 6 s), or set duration: Infinity."
          })
        }
      }
    }
  }
}

export default {
  meta: { name: 'toast-action-timing' },
  rules: {
    'require-action-toast': { create: createRequireActionToastRule }
  }
}
