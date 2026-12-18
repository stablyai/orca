const wrappers = new Set([
  'ChainExpression',
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSInstantiationExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion'
])

export const hostCalls = new Set([
  'withHostProcessBootstrap',
  'withLiveHostProcessToken',
  'dropInheritedOrcaIdentityEnv',
  'claimHostMallocTunables'
])
const globals = new Set([
  'globalThis',
  'global',
  'Object',
  'Reflect',
  'process',
  'require',
  'module',
  'createRequire',
  ...hostCalls
])

export function unwrap(node) {
  while (wrappers.has(node?.type)) {
    node = node.expression
  }
  return node
}

function outer(node) {
  while (wrappers.has(node.parent?.type)) {
    node = node.parent
  }
  return node
}

const nodeMembers = new Map([
  ['process.env', 'env'],
  ['process.default', 'process'],
  ['module.createRequire', 'createRequire'],
  ['module.require', 'require'],
  ['module.default', 'module'],
  ['module.Module', 'module'],
  ['require.resolve', 'resolve']
])

function moduleBinding(path) {
  if (typeof path !== 'string') {
    return undefined
  }
  const name = path.replace(/^node:/, '')
  return name === 'process' || name === 'module' ? name : 'exports'
}

// Known bindings are strings. Keep literals and containers as AST nodes so copies stay distinct.
export function createBindings(sourceCode) {
  const cache = new WeakMap()
  let references

  function binding(id) {
    if (!references) {
      references = new WeakMap()
      for (const scope of sourceCode.scopeManager.scopes) {
        for (const ref of scope.references) {
          references.set(ref.identifier, ref.resolved)
        }
      }
    }
    const variable = references.get(id)
    const def = variable?.defs[0]
    if (!def) {
      return globals.has(id.name) ? id.name : undefined
    }
    if (def.type === 'Variable' && def.parent.kind !== 'const') {
      const write = variable.references.findLast(
        (ref) =>
          ref.isWrite() &&
          !ref.init &&
          ref.writeExpr?.range[1] <= id.range[0] &&
          ref.identifier.parent.operator === '=' &&
          ref.identifier.parent.type === 'AssignmentExpression' &&
          eager(ref.identifier)
      )
      if (write) {
        return value(write.writeExpr)
      }
    }
    if (!cache.has(def)) {
      cache.set(def, undefined)
      cache.set(def, definition(def))
    }
    return cache.get(def)
  }

  function literal(node) {
    const result = value(node)
    if (result?.type === 'Literal') {
      return result.value
    }
    if (result?.type === 'TemplateLiteral' && !result.expressions.length) {
      return result.quasis[0].value.cooked
    }
    return undefined
  }

  function key(node) {
    const property = node.property ?? node.key
    return !node.computed && property.type === 'Identifier' ? property.name : literal(property)
  }

  function member(object, name) {
    if (name === undefined) {
      return undefined
    }
    if (object === 'globalThis' || object === 'global') {
      return globals.has(name) ? name : undefined
    }
    if (object === 'exports' && hostCalls.has(name)) {
      return name
    }
    if (typeof object === 'string') {
      const path = `${object}.${name}`
      return object === 'Object' || object === 'Reflect' ? path : nodeMembers.get(path)
    }
    if (object?.type === 'ArrayExpression') {
      return value(object.elements[name])
    }
    if (object?.type === 'ObjectExpression') {
      const prop = object.properties.findLast((p) => p.type === 'Property' && key(p) === name)
      return value(prop?.value)
    }
    return undefined
  }

  function invocation(call) {
    const callee = unwrap(call.callee)
    const args = call.arguments
    if (callee.type === 'MemberExpression') {
      const method = key(callee)
      if (method === 'call' || method === 'apply' || method === 'bind') {
        return {
          target: value(callee.object),
          args: method === 'apply' ? (value(args[1])?.elements ?? []) : args.slice(1),
          bound: method === 'bind'
        }
      }
    }
    return { target: value(callee), args }
  }

  function iife(fn) {
    const expression = outer(fn)
    let callee = expression
    if (expression.parent.type === 'MemberExpression' && expression.parent.object === expression) {
      if (!['call', 'apply'].includes(key(expression.parent))) {
        return undefined
      }
      callee = outer(expression.parent)
    }
    const call = callee.parent
    if (call.type !== 'CallExpression' || call.callee !== callee) {
      return undefined
    }
    return invocation(call).args
  }

  function eager(node) {
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent
      if (parent.type === 'FunctionDeclaration') {
        return false
      }
      if (parent.type === 'ArrowFunctionExpression' || parent.type === 'FunctionExpression') {
        if ((parent.generator && child === parent.body) || !iife(parent)) {
          return false
        }
      }
      if (
        (parent.type === 'PropertyDefinition' || parent.type === 'AccessorProperty') &&
        !parent.static &&
        child === parent.value
      ) {
        return false
      }
    }
    return true
  }

  // Follow the actual binding identifier back through nested defaults and destructuring.
  function project(id, pattern, source) {
    if (id === pattern) {
      return source
    }
    const parent = id.parent
    if (parent.type === 'AssignmentPattern') {
      const supplied = project(parent, pattern, source)
      return supplied === undefined ? value(parent.right) : supplied
    }
    if (parent.type === 'Property') {
      return member(project(parent.parent, pattern, source), key(parent))
    }
    if (parent.type === 'ArrayPattern') {
      return member(project(parent, pattern, source), parent.elements.indexOf(id))
    }
    return undefined
  }

  function loopItems(node) {
    const iterable = value(node)
    if (iterable?.type === 'ArrayExpression') {
      return iterable.elements
    }
    if (iterable?.type === 'CallExpression') {
      const { target, args } = invocation(iterable)
      if (target === 'Object.entries' || target === 'Object.values') {
        const props = value(args[0])?.properties ?? []
        return props
          .filter((p) => p.type === 'Property')
          .map((p) =>
            target === 'Object.entries'
              ? { type: 'ArrayExpression', elements: [null, p.value] }
              : p.value
          )
      }
    }
    return []
  }

  function definition({ type, name, node, parent }) {
    if (type === 'ImportBinding') {
      const mod = moduleBinding(parent?.source?.value ?? node.moduleReference?.expression?.value)
      if (node.type !== 'ImportSpecifier') {
        return mod
      }
      const imported = node.imported.name ?? node.imported.value
      return member(mod, imported)
    }
    if (type === 'Variable') {
      const loop = parent.parent
      if (loop.type === 'ForOfStatement' && loop.left === parent) {
        for (const item of loopItems(loop.right)) {
          const result = project(name, node.id, value(item))
          if (typeof result === 'string') {
            return result
          }
        }
        return undefined
      }
      return project(name, node.id, value(node.init))
    }
    if (type === 'Parameter') {
      const args = iife(node)
      if (!args) {
        return undefined
      }
      let pattern = name
      while (pattern.parent !== node) {
        pattern = pattern.parent
      }
      const index = node.params.indexOf(pattern)
      if (pattern.type === 'RestElement') {
        return { type: 'ArrayExpression', elements: args.slice(index) }
      }
      return project(name, pattern, value(args[index]))
    }
    if (type === 'FunctionName' && hostCalls.has(name.name)) {
      return name.name
    }
    return undefined
  }

  function value(input) {
    const node = unwrap(input)
    switch (node?.type) {
      case 'Identifier':
        return binding(node)
      case 'MemberExpression':
        return member(value(node.object), key(node))
      case 'SequenceExpression':
        return value(node.expressions.at(-1))
      case 'AwaitExpression':
        return value(node.argument)
      case 'ImportExpression':
        return moduleBinding(literal(node.source))
      case 'CallExpression': {
        const { target, args, bound } = invocation(node)
        if (bound) {
          return target
        }
        if (target === 'createRequire') {
          return 'require'
        }
        if (target === 'resolve') {
          return value(args[0])
        }
        if (target === 'require') {
          return moduleBinding(literal(args[0]))
        }
        if (target === 'Object.assign') {
          return value(args[0])
        }
        return node
      }
      default:
        return node ?? undefined
    }
  }

  return { eager, invocation, key, literal, value }
}
