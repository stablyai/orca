import { type ESTree, Visitor } from 'vite'

const loader = Symbol('require')
const factory = Symbol('createRequire')
const resolver = Symbol('resolve')
const nodeModule = Symbol('module')
type Value = string | symbol | undefined
type Binding = () => Value
type Scope = { parent?: Scope; bindings: Map<string, Binding>; functionScope?: boolean }
type AddRequest = (request: string | undefined, kind: 'esm' | 'require') => void
const globals = new Map<string, symbol>([
  ['require', loader],
  ['module', nodeModule],
  ['createRequire', factory]
])

function property(owner: Value, key: Value): Value {
  if (owner === nodeModule) {
    if (key === 'createRequire') {
      return factory
    }
    if (key === 'require') {
      return loader
    }
    if (key === 'default' || key === 'Module') {
      return nodeModule
    }
  }
  if (owner === loader && key === 'resolve') {
    return resolver
  }
  return undefined
}

function keyOf(key: ESTree.PropertyKey, computed: boolean, scope: Scope): Value {
  return !computed && key.type === 'Identifier' ? key.name : value(key, scope)
}

function value(node: ESTree.Node | undefined | null, scope: Scope): Value {
  if (node?.type === 'Literal') {
    return typeof node.value === 'string' ? node.value : undefined
  }
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) {
    return node.quasis[0]?.value.cooked ?? undefined
  }
  if (node?.type === 'Identifier') {
    const binding = scope.bindings.get(node.name)
    if (binding) {
      return binding()
    }
    return scope.parent ? value(node, scope.parent) : globals.get(node.name)
  }
  if (node?.type === 'ChainExpression' || node?.type === 'ParenthesizedExpression') {
    return value(node.expression, scope)
  }
  if (node?.type === 'SequenceExpression') {
    return value(node.expressions.at(-1), scope)
  }
  if (node?.type === 'MemberExpression') {
    return property(value(node.object, scope), keyOf(node.property, node.computed, scope))
  }
  return node?.type === 'CallExpression' ? call(node, scope) : undefined
}

function call(node: ESTree.CallExpression, scope: Scope, addRequest?: AddRequest): Value {
  const { callee, arguments: args } = node
  let target = value(callee, scope)
  let first: ESTree.Node | undefined = args[0]
  if (callee.type === 'MemberExpression') {
    const key = keyOf(callee.property, callee.computed, scope)
    if (key === 'bind' || key === 'call' || key === 'apply') {
      target = value(callee.object, scope)
      if (key === 'bind') {
        if (target === loader && args[1]) {
          addRequest?.(request(args[1], scope), 'require')
        }
        return target
      }
      if (key === 'apply') {
        const array = args[1]
        first = array?.type === 'ArrayExpression' ? (array.elements[0] ?? undefined) : undefined
      } else {
        first = args[1]
      }
    }
  }
  if (target === factory) {
    return loader
  }
  if (target === resolver) {
    return request(first, scope)
  }
  if (target === loader) {
    const path = request(first, scope)
    addRequest?.(path, 'require')
    if (path === 'module' || path === 'node:module') {
      return nodeModule
    }
  }
  return undefined
}

function request(node: ESTree.Node | undefined, scope: Scope): string | undefined {
  const result = value(node, scope)
  return typeof result === 'string' ? result : undefined
}

function bind(scope: Scope, pattern: ESTree.ParamPattern, read: Binding = () => undefined): void {
  if (pattern.type === 'Identifier') {
    let resolved = false
    let result: Value
    scope.bindings.set(pattern.name, () => {
      if (!resolved) {
        resolved = true
        result = read()
      }
      return result
    })
  } else if (pattern.type === 'ObjectPattern') {
    for (const item of pattern.properties) {
      if (item.type === 'Property') {
        bind(scope, item.value, () => property(read(), keyOf(item.key, item.computed, scope)))
      } else {
        bind(scope, item.argument)
      }
    }
  } else if (pattern.type === 'AssignmentPattern') {
    bind(scope, pattern.left, () => read() ?? value(pattern.right, scope))
  } else if (pattern.type === 'RestElement') {
    bind(scope, pattern.argument)
  } else if (pattern.type === 'ArrayPattern') {
    for (const item of pattern.elements) {
      if (item) {
        bind(scope, item)
      }
    }
  }
}

export function visitBuiltModuleRequests(program: ESTree.Program, addRequest: AddRequest): void {
  let scope: Scope = { bindings: new Map(), functionScope: true }
  const pending: (() => void)[] = []
  function enter() {
    scope = { parent: scope, bindings: new Map() }
  }
  function leave() {
    if (scope.parent) {
      scope = scope.parent
    }
  }
  function enterFunction(node: ESTree.Function | ESTree.ArrowFunctionExpression) {
    if (node.type === 'FunctionDeclaration' && node.id) {
      bind(scope, node.id)
    }
    enter()
    scope.functionScope = true
    if (node.id) {
      bind(scope, node.id)
    }
    for (const param of node.params) {
      bind(scope, param)
    }
  }

  // Defer resolution until all declarations are known, including those after a function body.
  new Visitor({
    BlockStatement: enter,
    'BlockStatement:exit': leave,
    ArrowFunctionExpression: enterFunction,
    'ArrowFunctionExpression:exit': leave,
    FunctionExpression: enterFunction,
    'FunctionExpression:exit': leave,
    FunctionDeclaration: enterFunction,
    'FunctionDeclaration:exit': leave,
    CatchClause(node) {
      enter()
      if (node.param) {
        bind(scope, node.param)
      }
    },
    'CatchClause:exit': leave,
    ForStatement: enter,
    'ForStatement:exit': leave,
    ForInStatement: enter,
    'ForInStatement:exit': leave,
    ForOfStatement: enter,
    'ForOfStatement:exit': leave,
    VariableDeclaration(node) {
      const owner = scope
      let target = scope
      while (node.kind === 'var' && !target.functionScope && target.parent) {
        target = target.parent
      }
      for (const { id, init } of node.declarations) {
        bind(target, id, () => value(init, owner))
      }
    },
    ImportDeclaration(node) {
      const path = node.source.value
      addRequest(path, 'esm')
      for (const spec of node.specifiers) {
        const key = spec.type === 'ImportSpecifier' ? keyOf(spec.imported, false, scope) : 'default'
        bind(scope, spec.local, () =>
          path === 'module' || path === 'node:module' ? property(nodeModule, key) : undefined
        )
      }
    },
    ExportNamedDeclaration: (node) => addRequest(node.source?.value, 'esm'),
    ExportAllDeclaration: (node) => addRequest(node.source.value, 'esm'),
    ImportExpression(node) {
      const owner = scope
      pending.push(() => addRequest(request(node.source, owner), 'esm'))
    },
    CallExpression(node) {
      const owner = scope
      pending.push(() => call(node, owner, addRequest))
    }
  }).visit(program)
  for (const resolve of pending) {
    resolve()
  }
}
