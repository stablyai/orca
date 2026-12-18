import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ESTree } from 'vite'
import { builtinMember, builtins, globals } from './node-builtins.mts'
import { createInvocations, unwrap, type Invocation, type Value } from './node-invocation.mts'

function text(value: string): Value {
  return { type: 'Text', value }
}

function url(href: string): Value {
  return { type: 'URL', value: href }
}

function filePath(path: string) {
  if (!/^file:/i.test(path)) {
    return path
  }
  try {
    return fileURLToPath(path)
  } catch {
    return undefined
  }
}

function loaderBase(input: string, file: string) {
  const path = filePath(input)
  if (!path || !isAbsolute(path)) {
    return dirname(file)
  }
  return path.endsWith('/') || path.endsWith(sep) ? path : dirname(path)
}

// Node API names stay distinct from user strings, including folded expressions.
export function createNodeExpressions(
  file: string,
  binding: (id: ESTree.BindingIdentifier | ESTree.ThisExpression) => Value[] | undefined,
  host?: {
    exports: ReadonlyMap<string, readonly string[]>
    modulePath: (source: string, base: string) => string | undefined
  }
) {
  const cache = new WeakMap<ESTree.Node, Value[]>()
  const loader: Value = { type: 'Loader', method: 'require', base: dirname(file) }
  const { expand, invocations } = createInvocations(values, key)

  function global(name: string): Value {
    if (name === 'require') {
      return loader
    }
    if (name === '__filename' || name === '__dirname') {
      return text(name === '__filename' ? file : dirname(file))
    }
    return globals.has(name) ? name : undefined
  }

  function moduleBinding(path: string, base = dirname(file)): Value {
    const name = path.replace(/^node:/, '')
    if (builtins.has(name)) {
      return name
    }
    const stem = host?.modulePath(path, base)
    return stem ? `exports:${stem}` : undefined
  }

  function strings(node: ESTree.Node | undefined | null, coerce = false): string[] {
    return values(node).flatMap((v) => {
      if (typeof v === 'string' || !v) {
        return []
      }
      if (v.type === 'Text' || v.type === 'URL') {
        return [v.value]
      }
      return coerce && v.type === 'Literal' ? [String(v.value)] : []
    })
  }

  function key(
    node: ESTree.MemberExpression | { key: ESTree.PropertyKey; computed: boolean },
    fixed = false
  ) {
    const prop = 'property' in node ? node.property : node.key
    if (!node.computed && prop.type === 'Identifier') {
      return prop.name
    }
    return fixed && values(prop).length !== 1 ? undefined : strings(prop, true)[0]
  }

  function member(owner: Value, name: string | undefined, seen = new Set<Value>()): Value[] {
    if (name === undefined || seen.has(owner)) {
      return [undefined]
    }
    if (owner === 'globalThis' || owner === 'global') {
      return [global(name)]
    }
    if (owner === 'module' && name === 'require') {
      return [loader]
    }
    if (typeof owner === 'string') {
      if (owner.startsWith('exports:')) {
        return [host?.exports.get(name)?.includes(owner.slice(8)) ? name : undefined]
      }
      return [builtinMember(owner, name)]
    }
    if (owner?.type === 'List' || owner?.type === 'ObjectExpression') {
      const written = owner.fields?.get(name)
      if (written) {
        return written.optional
          ? [...written.values, ...member(owner.original, name, seen)]
          : written.values
      }
    }
    if (owner?.type === 'Loader' && name === 'resolve') {
      return [{ ...owner, method: 'resolve' }]
    }
    if (owner?.type === 'URL' && (name === 'href' || name === 'pathname')) {
      return [text(name === 'href' ? owner.value : new URL(owner.value).pathname)]
    }
    if (owner?.type === 'List') {
      return values(owner.elements[Number(name)])
    }
    if (owner?.type === 'ObjectExpression') {
      seen.add(owner)
      for (const prop of owner.properties.toReversed()) {
        if (prop.type === 'SpreadElement') {
          const spread = values(prop.argument).flatMap((item) => member(item, name, seen))
          if (spread.some((item) => item !== undefined)) {
            return spread
          }
        } else if (key(prop) === name) {
          return values(prop.value)
        }
      }
    }
    return [undefined]
  }

  function callResult(call: Invocation, node: ESTree.CallExpression): Value[] {
    const { target, args, bound } = call
    if (bound) {
      return [{ type: 'Bound', call }]
    }
    if (target === 'createRequire') {
      const paths = strings(args[0])
      return (paths.length ? paths : [file]).map((path) => ({
        type: 'Loader',
        base: loaderBase(path, file),
        method: 'require'
      }))
    }
    if (typeof target !== 'string' && target?.type === 'Loader') {
      return strings(args[0]).map((path) =>
        target.method === 'resolve'
          ? text(path.startsWith('.') ? resolve(target.base, path) : path)
          : moduleBinding(path, target.base)
      )
    }
    if (target === 'path.join' || target === 'path.resolve') {
      const parts: string[] = []
      for (const arg of args) {
        const options = strings(arg)
        if (options.length !== 1) {
          return [node]
        }
        parts.push(options[0])
      }
      return [text(target === 'path.join' ? join(...parts) : resolve(...parts))]
    }
    if (target === 'getBuiltinModule') {
      return strings(args[0]).map((path) => moduleBinding(path))
    }
    if (target === 'pathToFileURL' || target === 'fileURLToPath') {
      return strings(args[0]).map((path) => {
        if (target === 'pathToFileURL') {
          return url(pathToFileURL(path).href)
        }
        const result = filePath(path)
        return result === undefined ? undefined : text(result)
      })
    }
    // Unknown calls may return either a supplied value or undefined, which runs a default.
    return target === 'Object.assign' ? values(args[0]) : [node, undefined]
  }

  function evaluate(node: ESTree.Node): Value[] {
    if (node.type === 'Identifier') {
      const resolved = binding(node)
      if (resolved) {
        return resolved
      }
      const value = host?.exports.has(node.name) ? node.name : global(node.name)
      return value === undefined && node.name !== 'undefined' ? [node, undefined] : [value]
    }
    if (node.type === 'ThisExpression') {
      return binding(node) ?? [undefined]
    }
    if (node.type === 'Literal') {
      return typeof node.value === 'string' ? [text(node.value)] : [node]
    }
    if (node.type === 'TemplateLiteral') {
      let parts = [node.quasis[0].value.cooked ?? '']
      for (const [i, expr] of node.expressions.entries()) {
        const suffix = node.quasis[i + 1].value.cooked ?? ''
        const slots = strings(expr, true)
        parts = parts.flatMap((prefix) => slots.map((slot) => prefix + slot + suffix))
      }
      return parts.length ? parts.map(text) : [node]
    }
    if (node.type === 'BinaryExpression') {
      if (node.operator !== '+') {
        return [node]
      }
      const left = strings(node.left)
      const right = strings(node.right)
      if (!left.length && !right.length) {
        return [node]
      }
      const joined = strings(node.left, right.length > 0).flatMap((a) =>
        strings(node.right, left.length > 0).map((b) => text(a + b))
      )
      return joined.length ? joined : [node]
    }
    if (node.type === 'ConditionalExpression') {
      return [...values(node.consequent), ...values(node.alternate)]
    }
    if (node.type === 'LogicalExpression') {
      return [...values(node.left), ...values(node.right)]
    }
    if (node.type === 'AssignmentExpression') {
      return values(node.right)
    }
    if (node.type === 'ArrayExpression') {
      return [{ type: 'List', elements: expand(node.elements) }]
    }
    if (node.type === 'SequenceExpression') {
      return values(node.expressions.at(-1))
    }
    if (node.type === 'UnaryExpression') {
      return node.operator === 'void' ? [undefined] : [node]
    }
    if (node.type === 'MemberExpression') {
      const name = key(node)
      if (
        node.object.type === 'MetaProperty' &&
        node.object.meta.name === 'import' &&
        name === 'url'
      ) {
        return [text(pathToFileURL(file).href)]
      }
      return values(node.object).flatMap((obj) => {
        if (
          obj === 'env' ||
          (typeof obj !== 'string' &&
            (obj?.type === 'Identifier' || obj?.type === 'CallExpression'))
        ) {
          return [node, undefined]
        }
        return member(obj, name)
      })
    }
    if (node.type === 'AwaitExpression') {
      return values(node.argument)
    }
    if (node.type === 'ImportExpression') {
      return strings(node.source).map((path) => moduleBinding(path))
    }
    if (node.type === 'NewExpression') {
      if (!values(node.callee).includes('URL')) {
        return [node]
      }
      const bases = strings(node.arguments[1])
      return strings(node.arguments[0]).flatMap((input) =>
        (bases.length ? bases : [undefined]).flatMap((base) =>
          URL.canParse(input, base) ? [url(new URL(input, base).href)] : []
        )
      )
    }
    if (node.type === 'CallExpression') {
      return invocations(node).flatMap((call) => callResult(call, node))
    }
    return [node]
  }

  function values(input: ESTree.Node | null | undefined): Value[] {
    const node = unwrap(input)
    if (!node) {
      return [undefined]
    }
    const known = cache.get(node)
    if (known) {
      return known
    }
    cache.set(node, [undefined])
    const results = [...new Set(evaluate(node))]
    if (!results.length) {
      results.push(undefined)
    }
    cache.set(node, results)
    return results
  }

  return { values, strings, key, member, invocations, moduleBinding }
}
