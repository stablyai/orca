import type { ESTree } from 'vite'
import type { Value } from './node-invocation.mts'

export type Branch = ESTree.IfStatement | ESTree.ConditionalExpression | ESTree.SwitchStatement
type Change = { optional: boolean; next: Value[] } | AliasWrites[]

function arms(branch: Branch) {
  if (branch.type !== 'SwitchStatement') {
    return [branch.consequent, branch.alternate]
  }
  const cases = branch.cases.filter((c, i) => c.consequent.length || i === branch.cases.length - 1)
  return branch.cases.some((c) => !c.test) ? cases : [...cases, null]
}

// Each arm starts with the same aliases. A missing else or default keeps the incoming values.
export class AliasWrites {
  private readonly changes = new Map<Branch | number, Change>()

  add(branches: Branch[], end: number, optional: boolean, next: Value[]) {
    let changes = this.changes
    for (const branch of branches) {
      const paths = arms(branch)
      const index = paths.findIndex((arm) => arm && arm.start < end && end <= arm.end)
      if (index === -1) {
        continue
      }
      let group = changes.get(branch)
      if (!Array.isArray(group)) {
        group = paths.map(() => new AliasWrites())
        changes.set(branch, group)
      }
      changes = group[index].changes
    }
    changes.set(end, { optional, next })
  }

  apply(initial: Value[]): Value[] {
    let result = initial
    for (const change of this.changes.values()) {
      if (Array.isArray(change)) {
        result = [...new Set(change.flatMap((arm) => arm.apply(result)))]
      } else {
        result = change.optional ? [...result, ...change.next] : change.next
      }
    }
    return result
  }
}
