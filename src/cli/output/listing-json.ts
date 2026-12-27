import { getRequiredStringFlagAllowingEmpty } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { LISTINGS, isListing } from './listing-fields'

export type ListingProjection = {
  fields: ReadonlySet<string>
  project: (result: unknown) => unknown
}

export function selectListing(
  commandPath: readonly string[],
  flags: Map<string, string | boolean>
): ListingProjection | undefined {
  const compact = flags.has('compact')
  if (!compact && !flags.has('fields')) {
    return undefined
  }
  const command = commandPath.join(' ')
  if (!isListing(command)) {
    return undefined
  }
  if (!flags.has('json')) {
    throw new RuntimeClientError('invalid_argument', '--compact and --fields require --json')
  }
  if (compact && flags.has('fields')) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --compact or --fields')
  }
  const listing = LISTINGS[command]
  const fields = new Set(
    compact
      ? listing.compact
      : getRequiredStringFlagAllowingEmpty(flags, 'fields')
          .split(',')
          .map((name) => name.trim())
  )
  if (compact && command === 'worktree ps' && flags.has('agent-wait')) {
    fields.add('agents.agentWait')
  }
  for (const name of fields) {
    if (!listing.fields.includes(name)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Invalid field ${JSON.stringify(name)} for ${command}. Valid fields: ${listing.fields.join(', ')}`
      )
    }
  }
  const projectRow = rowSelector(fields)
  const key = listing.key
  return {
    fields,
    project(result) {
      if (!isRecord(result) || !Array.isArray(result[key])) {
        throw new RuntimeClientError('invalid_response', `Expected ${command} to return ${key}`)
      }
      return { ...result, [key]: result[key].map(projectRow) }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function pick(value: unknown, keys: string[]): unknown {
  if (!isRecord(value)) {
    return value
  }
  const output: Record<string, unknown> = {}
  for (const key of keys) {
    if (Object.hasOwn(value, key)) {
      output[key] = value[key]
    }
  }
  return output
}

function rowSelector(fields: Set<string>): (value: unknown) => unknown {
  const columns = new Map<string, string[]>()
  for (const field of fields) {
    const [name, child] = field.split('.')
    const keys = columns.get(name) ?? []
    if (child) {
      keys.push(child)
    }
    columns.set(name, keys)
  }
  return (row) => {
    if (!isRecord(row)) {
      return row
    }
    const output: Record<string, unknown> = {}
    for (const [name, children] of columns) {
      if (!Object.hasOwn(row, name)) {
        continue
      }
      const value = row[name]
      output[name] = fields.has(name)
        ? value
        : Array.isArray(value)
          ? value.map((item) => pick(item, children))
          : pick(value, children)
    }
    return output
  }
}
