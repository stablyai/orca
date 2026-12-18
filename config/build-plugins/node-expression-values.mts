import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ESTree } from 'vite'
import { createInvocations, unwrap, type Invocation, type Value } from './node-invocation.mts'

const globals = new Set([
  'globalThis',
  'global',
  'Object',
  'Reflect',
  'process',
  'module',
  'URL',
  'createRequire'
])
const properties = new Map([
  ['process.env', 'env'],
  ['process.default', 'process'],
  ['process.getBuiltinModule', 'getBuiltinModule'],
  ['module.createRequire', 'createRequire'],
  ['module.default', 'module'],
  ['module.Module', 'module'],
  ['url.pathToFileURL', 'pathToFileURL'],
  ['url.fileURLToPath', 'fileURLToPath'],
  ['url.URL', 'URL']
])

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
  hostExports: ReadonlyMap<string, string> = new Map()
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

  function moduleBinding(path: string): Value {
    const name = path.replace(/^node:/, '')
    if (name === 'process' || name === 'module' || name === 'url') {
      return name
    }
    const stem = path
      .split(/[?#]/)[0]
      .split(/[/\\]/)
      .at(-1)
      ?.replace(/\.[cm]?[jt]sx?$/, '')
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

  function key(node: ESTree.MemberExpression | { key: ESTree.PropertyKey; computed: boolean }) {
    const prop = 'property' in node ? node.property : node.key
    return !node.computed && prop.type === 'Identifier' ? prop.name : strings(prop, true)[0]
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
        return [hostExports.get(name) === owner.slice(8) ? name : undefined]
      }
      const path = `${owner}.${name}`
      return [owner === 'Object' || owner === 'Reflect' ? path : properties.get(path)]
    }
    if (owner?.type === 'Loader' && name === 'resolve') {
      return [{ ...owner, method: 'resolve' }]
    }
    if (owner?.type === 'URL' && name === 'href') {
      return [text(owner.value)]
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
          : moduleBinding(path)
      )
    }
    if (target === 'getBuiltinModule') {
      return strings(args[0]).map(moduleBinding)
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
    return target === 'Object.assign' ? values(args[0]) : [node]
  }

  function evaluate(node: ESTree.Node): Value[] {
    if (node.type === 'Identifier') {
      return binding(node) ?? [hostExports.has(node.name) ? node.name : global(node.name)]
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
      return values(node.object).flatMap((obj) => member(obj, name))
    }
    if (node.type === 'AwaitExpression') {
      return values(node.argument)
    }
    if (node.type === 'ImportExpression') {
      return strings(node.source).map(moduleBinding)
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
