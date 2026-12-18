import { type ESTree, Visitor } from 'vite'
import { AliasWrites, contains, setMember, type Branch, type Update } from './node-alias-writes.mts'
import { createNodeExpressions } from './node-expression-values.mts'
import type { Invocation, Value } from './node-invocation.mts'

type Read = () => Value[]
type Write = { scope: Scope; end: number; update: Update }
type Binding = { initial: Read; writes: Write[] }
type Frame = ESTree.Program | ESTree.Function | ESTree.ArrowFunctionExpression
type Scope = {
  parent?: Scope
  frame: Frame
  bindings: Map<string, Binding>
  conditional?: ESTree.Node
  branches: Branch[]
  defaults: Read[]
}
type AddRequest = (request: string, kind: 'esm' | 'require', base?: string) => void

function lookup(scope: Scope | undefined, name: string): Binding | undefined {
  for (let current = scope; current; current = current.parent) {
    const binding = current.bindings.get(name)
    if (binding) {
      return binding
    }
  }
  return undefined
}

export function visitBuiltModuleRequests(
  program: ESTree.Program,
  file: string,
  addRequest: AddRequest
): void {
  let scope: Scope = { bindings: new Map(), frame: program, branches: [], defaults: [] }
  const owners = new WeakMap<ESTree.Node, Scope>()
  const immediate = new WeakMap<ESTree.Node, Invocation>()
  const assignments: (() => void)[] = []
  const requests = new Map<ESTree.CallExpression | ESTree.ImportExpression, Scope>()
  const firstCases = new Map<ESTree.SwitchCase, ESTree.SwitchStatement>()
  const inputs = new WeakMap<ESTree.Node, Read>()
  const loops = new WeakMap<ESTree.Node, Read>()
  const { values, strings, key, member, invocations, moduleBinding } = createNodeExpressions(
    file,
    binding
  )

  function skipped(owner: Scope) {
    return owner.defaults.some((input) => !input().includes(undefined))
  }

  function binding(id: ESTree.BindingIdentifier | ESTree.ThisExpression): Value[] | undefined {
    const owner = owners.get(id)
    if (id.type === 'ThisExpression') {
      return owner && values(immediate.get(owner.frame)?.receiver)
    }
    const variable = lookup(owner, id.name)
    if (!variable || !owner) {
      return undefined
    }
    if (!variable.writes.length) {
      return variable.initial()
    }
    const writes = new AliasWrites()
    for (const write of variable.writes) {
      const { frame, conditional, branches, defaults } = write.scope
      if (!contains(frame, id) && !immediate.has(frame)) {
        continue
      }
      const later = write.end > id.start
      if ((later && (frame === owner.frame || immediate.has(frame))) || skipped(write.scope)) {
        continue
      }
      const optional =
        later ||
        (!!conditional && !contains(conditional, id)) ||
        defaults.some((input) => input().length > 1)
      writes.add(branches, write.end, optional, write.update)
    }
    return writes.apply(variable.initial(), id)
  }

  function bind(target: Scope, pattern: ESTree.Node, read: Read = () => [undefined], end?: number) {
    if (pattern.type === 'Identifier') {
      if (end !== undefined) {
        lookup(target, pattern.name)?.writes.push({ scope: target, end, update: read })
      } else {
        target.bindings.set(pattern.name, { initial: read, writes: [] })
      }
    } else if (
      pattern.type === 'MemberExpression' &&
      pattern.object.type === 'Identifier' &&
      end !== undefined
    ) {
      lookup(target, pattern.object.name)?.writes.push({
        scope: target,
        end,
        update: (current) => setMember(current, key(pattern, true), read)
      })
    } else if (pattern.type === 'ObjectPattern') {
      for (const item of pattern.properties) {
        if (item.type === 'Property') {
          bind(target, item.value, () => read().flatMap((v) => member(v, key(item))), end)
        } else {
          bind(target, item.argument, undefined, end)
        }
      }
    } else if (pattern.type === 'AssignmentPattern') {
      inputs.set(pattern, read)
      bind(
        target,
        pattern.left,
        () => read().flatMap((v) => (v === undefined ? values(pattern.right) : [v])),
        end
      )
    } else if (pattern.type === 'RestElement') {
      bind(target, pattern.argument, read, end)
    } else if (pattern.type === 'ArrayPattern') {
      for (const [i, item] of pattern.elements.entries()) {
        if (item) {
          bind(target, item, () => read().flatMap((v) => member(v, String(i))), end)
        }
      }
    }
  }

  function enter() {
    scope = { ...scope, parent: scope, bindings: new Map() }
  }
  function choice(node: Branch) {
    enter()
    scope.branches = [...scope.branches, node]
  }
  function branch(node: ESTree.Node) {
    enter()
    scope.conditional = node
  }
  function leave() {
    if (scope.parent) {
      scope = scope.parent
    }
  }
  function enterFunction(node: ESTree.Function | ESTree.ArrowFunctionExpression) {
    if (node.type === 'FunctionDeclaration' && node.id) {
      bind(scope, node.id, () => [node])
    }
    choice(node)
    scope.frame = node
    if (node.id) {
      bind(scope, node.id, () => [node])
    }
    for (const [i, param] of node.params.entries()) {
      bind(scope, param, () => {
        const args = immediate.get(node)?.args ?? []
        return param.type === 'RestElement'
          ? [{ type: 'List', elements: args.slice(i) }]
          : values(args[i])
      })
    }
  }

  // Finish collecting declarations and writes before reading a deferred function's captures.
  new Visitor({
    Identifier(node) {
      owners.set(node, scope)
    },
    ThisExpression(node) {
      owners.set(node, scope)
    },
    AssignmentPattern(node) {
      enter()
      scope.defaults = [...scope.defaults, () => inputs.get(node)?.() ?? [undefined]]
    },
    'AssignmentPattern:exit': leave,
    BlockStatement: enter,
    'BlockStatement:exit': leave,
    StaticBlock: enter,
    'StaticBlock:exit': leave,
    ArrowFunctionExpression: enterFunction,
    'ArrowFunctionExpression:exit': leave,
    FunctionExpression: enterFunction,
    'FunctionExpression:exit': leave,
    FunctionDeclaration: enterFunction,
    'FunctionDeclaration:exit': leave,
    CatchClause(node) {
      branch(node)
      if (node.param) {
        bind(scope, node.param)
      }
    },
    'CatchClause:exit': leave,
    SwitchStatement(node) {
      if (node.cases[0]) {
        firstCases.set(node.cases[0], node)
      }
    },
    SwitchCase(node) {
      const statement = firstCases.get(node)
      if (statement) {
        choice(statement)
      }
    },
    'SwitchStatement:exit'(node) {
      if (node.cases.length) {
        leave()
      }
    },
    IfStatement: choice,
    'IfStatement:exit': leave,
    ConditionalExpression: choice,
    'ConditionalExpression:exit': leave,
    LogicalExpression: branch,
    'LogicalExpression:exit': leave,
    WhileStatement: branch,
    'WhileStatement:exit': leave,
    ForStatement: branch,
    'ForStatement:exit': leave,
    ForInStatement: branch,
    'ForInStatement:exit': leave,
    ForOfStatement(node) {
      branch(node)
      const owner = scope
      const items = () =>
        values(node.right).flatMap((v) =>
          typeof v !== 'string' && v?.type === 'List' ? v.elements.flatMap(values) : []
        )
      if (node.left.type === 'VariableDeclaration') {
        loops.set(node.left, items)
      } else {
        assignments.push(() => bind(owner, node.left, items, node.right.end))
      }
    },
    'ForOfStatement:exit': leave,
    VariableDeclaration(node) {
      let target = scope
      while (node.kind === 'var' && target.parent?.frame === target.frame) {
        target = target.parent
      }
      for (const { id, init } of node.declarations) {
        bind(target, id, loops.get(node) ?? (() => values(init)))
      }
    },
    'AssignmentExpression:exit'(node) {
      if (['=', '||=', '&&=', '??='].includes(node.operator)) {
        const owner = node.operator === '=' ? scope : { ...scope, conditional: node }
        assignments.push(() => bind(owner, node.left, () => values(node.right), node.end))
      }
    },
    ImportDeclaration(node) {
      const path = node.source.value
      addRequest(path, 'esm')
      for (const spec of node.specifiers) {
        const mod = moduleBinding(path)
        if (spec.type === 'ImportSpecifier') {
          const name =
            spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
          bind(scope, spec.local, () => member(mod, name))
        } else {
          bind(scope, spec.local, () => [mod])
        }
      }
    },
    ExportNamedDeclaration(node) {
      if (node.source) {
        addRequest(node.source.value, 'esm')
      }
    },
    ExportAllDeclaration: (node) => addRequest(node.source.value, 'esm'),
    ImportExpression: (node) => requests.set(node, scope),
    CallExpression: (node) => requests.set(node, scope)
  }).visit(program)
  for (const assign of assignments) {
    assign()
  }
  for (const [node, owner] of requests) {
    if (skipped(owner)) {
      continue
    }
    if (node.type === 'ImportExpression') {
      for (const path of strings(node.source)) {
        addRequest(path, 'esm')
      }
      continue
    }
    for (const call of invocations(node)) {
      const target = call.target
      if (call.bound || typeof target === 'string' || !target) {
        continue
      }
      if (target.type === 'Loader' && target.method === 'require') {
        for (const path of strings(call.args[0])) {
          addRequest(path, 'require', target.base)
        }
      }
      if (
        (target.type === 'FunctionExpression' || target.type === 'ArrowFunctionExpression') &&
        node.start <= target.start &&
        target.end <= node.end
      ) {
        immediate.set(target, call)
      }
    }
  }
}
