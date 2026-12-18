import type { ESTree } from 'vite'
import type { Value } from './node-invocation.mts'

export type Branch =
  | ESTree.IfStatement
  | ESTree.ConditionalExpression
  | ESTree.SwitchStatement
  | ESTree.Function
  | ESTree.ArrowFunctionExpression
export type Update = (current: Value[]) => Value[]
type Exits = { breaks: Value[]; returns: Value[] }
type Choice = { branch: Branch; arms: AliasWrites[] }
type Change = { end: number } & (
  | { optional: boolean; update: Update }
  | Choice
  | { exit: 'BreakStatement' | 'ReturnStatement' | 'ThrowStatement' }
)

export function contains(parent: ESTree.Node, node: ESTree.Node) {
  return parent.start <= node.start && node.end <= parent.end
}

function localObject(value: Value) {
  return typeof value !== 'string' && (value?.type === 'ObjectExpression' || value?.type === 'List')
}

export function setMember(
  current: Value[],
  name: string | undefined,
  read: () => Value[]
): Value[] {
  return current.map((value) => {
    if (name === undefined || !localObject(value)) {
      return value
    }
    const fields = new Map(value.fields).set(name, { values: read(), optional: false })
    return { ...value, original: value.original ?? value, fields }
  })
}

// Keep alternatives per field. Independent conditional writes otherwise multiply object snapshots.
function union(values: Value[]) {
  const result = new Map<Value, Value>()
  for (const value of values) {
    if (!localObject(value)) {
      result.set(value, value)
      continue
    }
    const original = value.original ?? value
    const prev = result.get(original)
    if (!localObject(prev) || prev === value) {
      result.set(original, value)
      continue
    }
    const fields = new Map(prev.fields)
    const names = new Set([...fields.keys(), ...(value.fields?.keys() ?? [])])
    for (const name of names) {
      const left = fields.get(name)
      const right = value.fields?.get(name)
      if (left !== right) {
        fields.set(name, {
          optional: !left || !right || left.optional || right.optional,
          values: [...new Set([...(left?.values ?? []), ...(right?.values ?? [])])]
        })
      }
    }
    result.set(original, { ...value, original, fields })
  }
  return [...result.values()]
}

function arms(branch: Branch) {
  if (branch.type === 'SwitchStatement') {
    return branch.cases
  }
  return 'body' in branch ? [branch.body] : [branch.consequent, branch.alternate]
}

export class AliasWrites {
  private readonly changes: Change[] = []
  private readonly choices = new Map<Branch, Choice>()

  private choice(branch: Branch) {
    let choice = this.choices.get(branch)
    if (!choice) {
      choice = { branch, arms: arms(branch).map(() => new AliasWrites()) }
      this.choices.set(branch, choice)
      this.changes.push({ ...choice, end: branch.end })
    }
    return choice
  }

  add(branches: Branch[], end: number, optional: boolean, update: Update) {
    const writes = branches.reduce<AliasWrites>((group, branch) => {
      const index = arms(branch).findIndex((arm) => arm && arm.start < end && end <= arm.end)
      return index === -1 ? group : group.choice(branch).arms[index]
    }, this)
    writes.changes.push({ end, optional, update })
  }

  // A branch with no writes can still divert an earlier write past the next one.
  private includeExits(node: ESTree.Node) {
    if (node.type === 'BlockStatement' || node.type === 'SwitchCase') {
      for (const child of node.type === 'BlockStatement' ? node.body : node.consequent) {
        this.includeExits(child)
      }
    } else if (node.type === 'IfStatement') {
      this.choice(node)
    } else if (
      node.type === 'BreakStatement' ||
      node.type === 'ReturnStatement' ||
      node.type === 'ThrowStatement'
    ) {
      this.changes.push({ end: node.end, exit: node.type })
    }
  }

  apply(
    initial: Value[],
    at: ESTree.Node,
    exits: Exits = { breaks: [], returns: [] },
    arm?: ESTree.Node
  ): Value[] {
    if (arm && !contains(arm, at)) {
      this.includeExits(arm)
    }
    let result = initial
    for (const change of this.changes.sort((a, b) => a.end - b.end)) {
      if ('branch' in change) {
        result = merge(change, result, at, exits)
        if (!result.length) {
          return []
        }
      } else if ('exit' in change) {
        if (change.exit === 'BreakStatement') {
          exits.breaks.push(...result)
        } else if (change.exit === 'ReturnStatement') {
          exits.returns.push(...result)
        }
        return []
      } else {
        const next = change.update(result)
        result = change.optional ? union([...result, ...next]) : next
      }
    }
    return result
  }
}

function merge(choice: Choice, initial: Value[], at: ESTree.Node, exits: Exits) {
  const { branch } = choice
  const isSwitch = branch.type === 'SwitchStatement'
  const after: Value[] = []
  if (isSwitch) {
    exits = { ...exits, breaks: after }
    if (!branch.cases.some((arm) => !arm.test)) {
      after.push(...initial)
    }
  } else if ('body' in branch) {
    exits = { ...exits, returns: after }
  }
  let fallthrough: Value[] = []
  for (const [i, arm] of arms(branch).entries()) {
    if (!isSwitch && contains(branch, at) && (!arm || !contains(arm, at))) {
      continue
    }
    if (!arm) {
      after.push(...initial)
      continue
    }
    // A case can be entered directly even when the preceding case falls through.
    const incoming = fallthrough.length ? union([...initial, ...fallthrough]) : initial
    const result = choice.arms[i].apply(incoming, at, exits, arm)
    if (contains(arm, at)) {
      return result
    }
    if (isSwitch) {
      fallthrough = result
    } else {
      after.push(...result)
    }
  }
  return union([...after, ...fallthrough])
}
