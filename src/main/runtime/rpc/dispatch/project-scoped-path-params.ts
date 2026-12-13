// The path params of a project-scoped pairing's call (project-scoped-call-admission.ts): each one
// confined to the shared checkout, then written back as the symlink-free path the handler runs on.
import type { RpcMethod } from '../core'
import type { ConfinedPath } from './project-scoped-paths'
import { PROJECT_SCOPE_REFUSAL } from './project-scoped-streams'

type Row = Record<string, unknown>

/** `lists` keeps each entry's position; null is one that was refused and never reaches the handler. */
export type ConfinedPaths = {
  single: Map<string, ConfinedPath>
  lists: Map<string, (ConfinedPath | null)[]>
}

export async function confinePaths(
  root: string,
  params: Row,
  rule: { paths?: readonly string[]; pathLists?: readonly string[] },
  confine: (root: string, path: string) => Promise<ConfinedPath | null>
): Promise<ConfinedPaths | null> {
  const single = new Map<string, ConfinedPath>()
  for (const field of rule.paths ?? []) {
    const value = params[field]
    if (value === undefined) {
      continue
    }
    const confined = typeof value === 'string' ? await confine(root, value) : null
    if (!confined) {
      return null
    }
    single.set(field, confined)
  }
  const lists: ConfinedPaths['lists'] = new Map()
  for (const field of rule.pathLists ?? []) {
    const value = params[field]
    if (value === undefined) {
      continue
    }
    if (!Array.isArray(value)) {
      return null
    }
    const confined: (ConfinedPath | null)[] = []
    for (const path of value) {
      if (typeof path !== 'string') {
        return null
      }
      confined.push(await confine(root, path))
    }
    lists.set(field, confined)
  }
  return { single, lists }
}

export function pinnedParams(
  params: Row,
  checkout: { selector: string },
  paths: ConfinedPaths | null,
  extra: Row = {}
): Row {
  const pinned: Row = { ...params, ...extra, worktree: checkout.selector }
  for (const [field, confined] of paths?.single ?? []) {
    pinned[field] = confined.relativePath
  }
  for (const [field, confined] of paths?.lists ?? []) {
    pinned[field] = confined.flatMap((path) => (path ? [path.relativePath] : []))
  }
  return pinned
}

/** One answer row per asked path: the handler's rows for the admitted ones, a refusal for the rest. */
export function refusedRowsRestored(
  method: RpcMethod,
  admitted: readonly (ConfinedPath | null)[]
): RpcMethod {
  return {
    ...method,
    handler: async (params, context) => {
      const rows = await method.handler(params, context)
      if (!Array.isArray(rows) || rows.length !== admitted.filter(Boolean).length) {
        return rows
      }
      let next = 0
      return admitted.map((path) => (path ? rows[next++] : { error: PROJECT_SCOPE_REFUSAL }))
    }
  }
}
