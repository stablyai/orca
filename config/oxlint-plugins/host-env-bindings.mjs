import { AliasWrites, contains, setMember } from '../build-plugins/node-alias-writes.mts'
import { createNodeExpressions } from '../build-plugins/node-expression-values.mts'
import { unwrap } from '../build-plugins/node-invocation.mts'

const functions = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const branches = new Set([
  'LogicalExpression',
  'CatchClause',
  'ForStatement',
  'ForOfStatement',
  'ForInStatement',
  'WhileStatement'
])

function outer(node) {
  while (unwrap(node.parent) === node) {
    node = node.parent
  }
  return node
}

export function createBindings(context, file, host) {
  const { values, strings, key, member, invocations, moduleBinding } = createNodeExpressions(
    file,
    binding,
    host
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
    return !frame(node) && !skipped(node)
  }

  function skipped(node) {
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent
      if (
        parent.type === 'AssignmentPattern' &&
        parent.right === child &&
        !parameter(parent).includes(undefined)
      ) {
        return true
      }
    }
    return false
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
      if (pattern.parent.type === 'VariableDeclarator' && pattern === pattern.parent.id) {
        return project(id, pattern, values(pattern.parent.init))
      }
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
    if (type === 'FunctionName' || type === 'ClassName') {
      return [node]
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
      if (child === parent.test || child === parent.init) {
        continue
      }
      if (
        functions.has(parent.type) ||
        parent.type === 'SwitchStatement' ||
        parent.type === 'IfStatement' ||
        parent.type === 'ConditionalExpression'
      ) {
        arms.push(parent)
      } else if (contains(child, id)) {
        continue
      } else if (parent.type === 'AssignmentPattern' && child === parent.right) {
        const inputs = parameter(parent)
        if (!inputs.includes(undefined)) {
          return
        }
        optional ||= inputs.length > 1
      } else if (branches.has(parent.type) && child !== parent.left) {
        optional = true
      }
    }
    const read = () =>
      project(target, write.left, loop ? loopItems(write.right) : values(write.right))
    const update =
      target.type === 'MemberExpression'
        ? (current) => setMember(current, key(target, true), read)
        : read
    writes.add(arms.toReversed(), write.right.end, optional, update)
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
      const binding = { initial: [undefined], assignments: [] }
      definitions.set(def, binding)
      binding.initial = definition(def)
      for (const ref of variable.references) {
        const object = outer(ref.identifier)
        const member = object.parent
        const direct = member.type === 'MemberExpression' && member.object === object
        if (direct || (ref.isWrite() && !ref.init)) {
          const target = direct ? member : ref.identifier
          const write = writeAt(target)
          if (write?.type === 'AssignmentExpression' || write?.type === 'ForOfStatement') {
            binding.assignments.push({ write, target })
          }
        }
      }
    }
    const { initial, assignments } = definitions.get(def)
    if (!assignments.length) {
      return initial
    }
    const writes = new AliasWrites()
    for (const { write, target } of assignments) {
      record(writes, write, target, id)
    }
    return writes.apply(initial, id)
  }

  return { eager, invocations, key, skipped, strings, values }
}
