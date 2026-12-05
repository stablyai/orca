// `--fields a,b.c`: keeps only the named dot paths of each listed row. A path through an array
// applies to each element.
import { RuntimeClientError } from '../runtime/connection/types'

type FieldTree = Map<string, FieldTree | true>

type JsonRecord = Record<string, unknown>

export type UnmatchedField = {
  field: string
  /** The part of the path that did resolve; empty for a row-level key. */
  under: string
  /** Keys the listed rows do have at that level. */
  available: string[]
}

export type RowProjection = {
  rows: unknown[]
  fieldCount: number
  /** Fields no listed row has: a typo, or a key the host only sends when it has a value. */
  unmatched: UnmatchedField[]
}

const OMITTED = Symbol('omitted')

export function projectRows(rows: readonly unknown[], fields: string): RowProjection {
  const paths = parseFieldPaths(fields)
  const tree = buildFieldTree(paths)
  return {
    rows: rows.map((row) => {
      const picked = pick(row, tree)
      return picked === OMITTED ? {} : picked
    }),
    fieldCount: paths.length,
    unmatched: paths.flatMap((path) => findUnmatched(rows, path) ?? [])
  }
}

function parseFieldPaths(fields: string): string[][] {
  const names = [
    ...new Set(
      fields
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
    )
  ]
  if (names.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--fields takes comma-separated field paths, such as path,branch,agents.state.'
    )
  }
  return names.map((name) => {
    const path = name.split('.')
    if (path.some((segment) => segment.length === 0)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--fields: "${name}" is not a field path. Separate nested keys with single dots, such as agents.state.`
      )
    }
    return path
  })
}

function buildFieldTree(paths: string[][]): FieldTree {
  const root: FieldTree = new Map()
  for (const path of paths) {
    let node = root
    for (const [depth, key] of path.entries()) {
      const existing = node.get(key)
      // A whole key already asked for covers every path under it.
      if (existing === true) {
        break
      }
      if (depth === path.length - 1) {
        node.set(key, true)
        break
      }
      const child: FieldTree = existing ?? new Map()
      node.set(key, child)
      node = child
    }
  }
  return root
}

function pick(value: unknown, tree: FieldTree): unknown {
  if (value === null) {
    return null
  }
  if (Array.isArray(value)) {
    return value.map((item) => pick(item, tree)).filter((item) => item !== OMITTED)
  }
  if (!isRecord(value)) {
    return OMITTED
  }
  const kept: [string, unknown][] = []
  for (const [key, subtree] of tree) {
    if (!Object.hasOwn(value, key)) {
      continue
    }
    const picked = subtree === true ? value[key] : pick(value[key], subtree)
    if (picked !== OMITTED) {
      kept.push([key, picked])
    }
  }
  return Object.fromEntries(kept)
}

function findUnmatched(rows: readonly unknown[], path: string[]): UnmatchedField | undefined {
  let values: unknown[] = [...rows]
  for (const [depth, key] of path.entries()) {
    const present = values.flat(Infinity).filter((value) => value !== null && value !== undefined)
    // Nothing at this level in any row, so there is nothing to check the key against.
    if (present.length === 0) {
      return undefined
    }
    const records = present.filter(isRecord)
    const holders = records.filter((record) => Object.hasOwn(record, key))
    if (holders.length === 0) {
      return {
        field: path.join('.'),
        under: path.slice(0, depth).join('.'),
        available: [...new Set(records.flatMap((record) => Object.keys(record)))].sort()
      }
    }
    values = holders.map((record) => record[key])
  }
  return undefined
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
