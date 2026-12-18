import { createNodeExpressions } from '../build-plugins/node-expression-values.mts'
import { unwrap } from '../build-plugins/node-invocation.mts'

export const hostCalls = new Map([
  ['withHostProcessBootstrap', 'host-process-bootstrap'],
  ['withLiveHostProcessToken', 'host-process-token'],
  ['dropInheritedOrcaIdentityEnv', 'inherited-orca-identity-env'],
  ['claimHostMallocTunables', 'host-malloc-tunables']
])

const functions = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const branches = new Set([
  'LogicalExpression',
  'SwitchCase',
  'CatchClause',
  'ForStatement',
  'ForOfStatement',
  'ForInStatement',
  'WhileStatement'
])

function contains(parent, node) {
  return parent.start <= node.start && node.end <= parent.end
}

// Each arm starts from the same set of aliases. A missing arm preserves the incoming values.
function afterWrites(initial, writes) {
  let result = initial
  for (const change of writes.values()) {
    if (change.consequent) {
      result = [
        ...new Set([
          ...afterWrites(result, change.consequent),
          ...afterWrites(result, change.alternate)
        ])
      ]
    } else {
      result = change.optional ? [...result, ...change.next] : change.next
    }
  }
  return result
}

function outer(node) {
  while (unwrap(node.parent) === node) {
    node = node.parent
  }
  return node
}

export function createBindings(context) {
  const { values, strings, key, member, invocations, moduleBinding } = createNodeExpressions(
    context.filename,
    binding,
    hostCalls
  )
  const definitions = new WeakMap()
  const calls = new WeakMap()
  let references

  function iife(fn) {
    if (calls.has(fn)) {
      return calls.get(fn)
    }
    calls.set(fn, undefined)
    let expr = outer(fn)
    while (expr.parent) {
      if (expr.parent.type === 'MemberExpression' && expr.parent.object === expr) {
        expr = outer(expr.parent)
      }
      const call = expr.parent
      if (call.type !== 'CallExpression') {
        break
      }
      const invocation = invocations(call).find((item) => item.target === fn)
      if (!invocation) {
        break
      }
      if (!invocation.bound) {
        calls.set(fn, invocation)
        return invocation
      }
      expr = outer(call)
    }
    return undefined
  }

  function frame(node) {
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent
      if (
        functions.has(parent.type) &&
        (!iife(parent) || (parent.generator && child === parent.body))
      ) {
        return parent
      }
      if (
        (parent.type === 'PropertyDefinition' || parent.type === 'AccessorProperty') &&
        !parent.static &&
        child === parent.value
      ) {
        return parent
      }
    }
    return undefined
  }

  function eager(node) {
    if (frame(node)) {
      return false
    }
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent
      if (
        parent.type === 'AssignmentPattern' &&
        parent.right === child &&
        !parameter(parent).includes(undefined)
      ) {
        return false
      }
    }
    return true
  }

  function project(id, pattern, source) {
    if (id === pattern) {
      return source
    }
    const parent = id.parent
    if (parent.type === 'AssignmentPattern') {
      return project(parent, pattern, source).flatMap((v) =>
        v === undefined ? values(parent.right) : [v]
      )
    }
    if (parent.type === 'Property') {
      return project(parent.parent, pattern, source).flatMap((v) => member(v, key(parent)))
    }
    if (parent.type === 'ArrayPattern') {
      return project(parent, pattern, source).flatMap((v) =>
        member(v, String(parent.elements.indexOf(id)))
      )
    }
    return [undefined]
  }

  function parameter(id) {
    let pattern = id
    while (pattern.parent && !functions.has(pattern.parent.type)) {
      pattern = pattern.parent
    }
    const fn = pattern.parent
    const args = fn && iife(fn)?.args
    if (!args || pattern === fn.body) {
      return [undefined]
    }
    const index = fn.params.filter((p) => p.name !== 'this').indexOf(pattern)
    return pattern.type === 'RestElement'
      ? [{ type: 'List', elements: args.slice(index) }]
      : project(id, pattern, values(args[index]))
  }

  function loopItems(node) {
    return values(node).flatMap((iterable) => {
      if (iterable?.type === 'List') {
        return iterable.elements.flatMap(values)
      }
      if (iterable?.type !== 'CallExpression') {
        return []
      }
      return invocations(iterable).flatMap(({ target, args }) => {
        if (target !== 'Object.entries' && target !== 'Object.values') {
          return []
        }
        return values(args[0]).flatMap((obj) =>
          (obj?.properties ?? [])
            .filter((p) => p.type === 'Property')
            .flatMap((p) =>
              target === 'Object.entries'
                ? [{ type: 'List', elements: [null, p.value] }]
                : values(p.value)
            )
        )
      })
    })
  }

  function definition({ type, name, node, parent }) {
    if (type === 'ImportBinding') {
      const path = parent?.source?.value ?? node.moduleReference?.expression?.value
      const mod = path && moduleBinding(path)
      return node.type === 'ImportSpecifier'
        ? member(mod, node.imported.name ?? node.imported.value)
        : [mod]
    }
    if (type === 'Variable') {
      const loop = parent.parent
      const source =
        loop.type === 'ForOfStatement' && loop.left === parent
          ? loopItems(loop.right)
          : values(node.init)
      return project(name, node.id, source)
    }
    return type === 'Parameter' ? parameter(name) : [undefined]
  }

  function writeAt(id) {
    let pattern = id
    while (
      ['Property', 'ObjectPattern', 'ArrayPattern', 'AssignmentPattern', 'RestElement'].includes(
        pattern.parent.type
      )
    ) {
      pattern = pattern.parent
    }
    const write = pattern.parent
    return write.left === pattern ? write : undefined
  }

  function record(writes, write, target, id) {
    const owner = frame(write)
    const later = write.right.end > id.start
    if ((owner && !contains(owner, id)) || (later && owner === frame(id))) {
      return
    }
    const arms = []
    const loop = write.type === 'ForOfStatement'
    let optional = later || (loop ? !contains(write.body, id) : write.operator !== '=')
    for (let child = write; child.parent && child.parent !== owner; child = child.parent) {
      const parent = child.parent
      if (contains(child, id) || child === parent.test || child === parent.init) {
        continue
      }
      if (parent.type === 'AssignmentPattern' && child === parent.right) {
        if (!parameter(parent).includes(undefined)) {
          return
        }
      } else if (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') {
        if (contains(parent, id)) {
          return
        }
        arms.push([parent, child === parent.consequent ? 'consequent' : 'alternate'])
      } else if (branches.has(parent.type) && child !== parent.left) {
        optional = true
      }
    }
    for (const [branch, arm] of arms.toReversed()) {
      if (!writes.has(branch)) {
        writes.set(branch, { consequent: new Map(), alternate: new Map() })
      }
      writes = writes.get(branch)[arm]
    }
    const source = loop ? loopItems(write.right) : values(write.right)
    writes.set(write, { optional, next: project(target, write.left, source) })
  }

  function binding(id) {
    if (id.type === 'ThisExpression') {
      for (let parent = id.parent; parent; parent = parent.parent) {
        if (parent.type === 'FunctionExpression' || parent.type === 'FunctionDeclaration') {
          return values(iife(parent)?.receiver)
        }
      }
      return [undefined]
    }
    if (!references) {
      references = new WeakMap()
      for (const scope of context.sourceCode.scopeManager.scopes) {
        for (const ref of scope.references) {
          references.set(ref.identifier, ref.resolved)
        }
      }
    }
    const variable = references.get(id)
    const def = variable?.defs[0]
    if (!def) {
      return undefined
    }
    if (!definitions.has(def)) {
      definitions.set(def, [undefined])
      definitions.set(def, definition(def))
    }
    const initial = definitions.get(def)
    if (def.parent?.kind === 'const' || def.type === 'ImportBinding') {
      return initial
    }
    const writes = new Map()
    for (const ref of variable.references) {
      if (ref.isWrite() && !ref.init) {
        const write = writeAt(ref.identifier)
        if (write?.type === 'AssignmentExpression' || write?.type === 'ForOfStatement') {
          record(writes, write, ref.identifier, id)
        }
      }
    }
    return afterWrites(initial, writes)
  }

  return { eager, invocations, key, strings, values }
}
