import { RuntimeClientError } from '../../runtime/connection/types'
import {
  WORK_WEIGHTS,
  type WorkWeight
} from '../../../shared/orchestration/hosts/host-registry-contract'
import {
  formatMib,
  parseSizeMib
} from '../../../shared/orchestration/hosts/host-resources-contract'
import type { HostPoolStatus } from '../../../shared/orchestration/hosts/host-pool-contract'

type SizeParam = { recipeId: string; cpu: number; memoryMib: number; ephemeralMib: number }

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function fields(text: string, flag: string): Map<string, string> {
  return new Map(
    text.split(',').map((part) => {
      const eq = part.indexOf('=')
      if (eq <= 0) {
        throw invalid(`--${flag} needs key=value pairs joined by commas, got "${part}".`)
      }
      return [part.slice(0, eq).trim(), part.slice(eq + 1).trim()]
    })
  )
}

function size(value: string | undefined, what: string): number {
  const mib = value === undefined ? null : parseSizeMib(value)
  if (mib === null) {
    throw invalid(`${what} needs a size such as 1536m or 8g.`)
  }
  return mib
}

function cpus(value: string | undefined, what: string): number {
  const n =
    value === undefined
      ? Number.NaN
      : value.endsWith('m')
        ? Number(value.slice(0, -1)) / 1000
        : Number(value)
  if (!Number.isFinite(n) || n <= 0) {
    throw invalid(`${what} needs a CPU count such as 2 or 500m.`)
  }
  return n
}

const SIZE_KEYS = ['cpu', 'memory', 'ephemeral']

/**
 * `--size light=<recipe>,cpu=500m,memory=1536m,ephemeral=2g` (repeatable), or `--size heavy=none`
 * to remove one; undefined when no --size was given.
 */
export function parsePoolSizes(
  entries: string[]
): Partial<Record<WorkWeight, SizeParam | null>> | undefined {
  if (entries.length === 0) {
    return undefined
  }
  const sizes: Partial<Record<WorkWeight, SizeParam | null>> = {}
  for (const entry of entries) {
    const parts = fields(entry, 'size')
    const unknownSize = [...parts.keys()].slice(1).filter((k) => !SIZE_KEYS.includes(k))
    if (unknownSize.length > 0) {
      throw invalid(`--size takes cpu, memory and ephemeral; unknown: ${unknownSize.join(', ')}.`)
    }
    const [first] = parts.keys()
    const weight = WORK_WEIGHTS.find((w) => w === first)
    if (!weight) {
      throw invalid(`--size starts with light=<recipe> or heavy=<recipe>, got "${entry}".`)
    }
    const recipeId = parts.get(weight) ?? ''
    sizes[weight] =
      recipeId === 'none'
        ? null
        : {
            recipeId,
            cpu: cpus(parts.get('cpu'), `--size ${weight} cpu`),
            memoryMib: size(parts.get('memory'), `--size ${weight} memory`),
            ephemeralMib: parts.has('ephemeral')
              ? size(parts.get('ephemeral'), `--size ${weight} ephemeral`)
              : 0
          }
  }
  return sizes
}

const BUDGET_KEYS = ['cpu', 'memory', 'ephemeral', 'pods']

/** `--budget cpu=8,memory=24g,ephemeral=40g,pods=6` (any subset), or `--budget none`. */
export function parsePoolBudget(text: string | undefined) {
  if (text === undefined) {
    return undefined
  }
  if (text === 'none') {
    return null
  }
  const parts = fields(text, 'budget')
  const unknown = [...parts.keys()].filter((k) => !BUDGET_KEYS.includes(k))
  if (unknown.length > 0) {
    throw invalid(`--budget takes ${BUDGET_KEYS.join(', ')}; unknown: ${unknown.join(', ')}.`)
  }
  return {
    cpu: parts.has('cpu') ? cpus(parts.get('cpu'), '--budget cpu') : null,
    memoryMib: parts.has('memory') ? size(parts.get('memory'), '--budget memory') : null,
    ephemeralMib: parts.has('ephemeral')
      ? size(parts.get('ephemeral'), '--budget ephemeral')
      : null,
    maxPods: parts.has('pods') ? Math.round(cpus(parts.get('pods'), '--budget pods')) : null
  }
}

const RUNNING = new Set(['creating', 'ready', 'resuming', 'suspending', 'destroying'])

/** The pool's sizes, budget (with what its running members use) and the room its recipe reports. */
export function poolLimitLines({
  pool,
  members,
  headroom,
  headroomError
}: HostPoolStatus): string[] {
  const lines: string[] = []
  for (const weight of WORK_WEIGHTS) {
    const s = pool.sizes?.[weight]
    if (s) {
      lines.push(
        `  size ${weight}: recipe ${s.recipeId}, ${s.cpu} cpu, ${formatMib(s.memoryMib)} memory, ${formatMib(s.ephemeralMib)} ephemeral`
      )
    }
  }
  const running = members.filter((m) => RUNNING.has(m.state))
  const used = (pick: (s: NonNullable<HostPoolStatus['pool']['sizes']>['light']) => number) =>
    running.reduce((sum, m) => {
      const s = m.sizeClass ? pool.sizes?.[m.sizeClass] : undefined
      return sum + (s ? pick(s) : 0)
    }, 0)
  const b = pool.budget
  if (b) {
    const parts = [
      b.memoryMib === null
        ? null
        : `memory ${formatMib(used((s) => s?.memoryMib ?? 0))} of ${formatMib(b.memoryMib)}`,
      b.cpu === null ? null : `cpu ${used((s) => s?.cpu ?? 0)} of ${b.cpu}`,
      b.ephemeralMib === null
        ? null
        : `ephemeral ${formatMib(used((s) => s?.ephemeralMib ?? 0))} of ${formatMib(b.ephemeralMib)}`,
      b.maxPods === null ? null : `pods ${running.length} of ${b.maxPods}`
    ].filter((p): p is string => p !== null)
    lines.push(`  budget: ${parts.join(', ')} in use`)
  }
  if (headroom) {
    const parts = [
      headroom.memoryMib === null ? null : `memory ${formatMib(Math.max(0, headroom.memoryMib))}`,
      headroom.cpu === null ? null : `cpu ${Math.max(0, headroom.cpu)}`,
      headroom.ephemeralMib === null
        ? null
        : `ephemeral ${formatMib(Math.max(0, headroom.ephemeralMib))}`,
      headroom.pods === null ? null : `pods ${Math.max(0, headroom.pods)}`,
      headroom.volumes === null ? null : `volumes ${Math.max(0, headroom.volumes)}`
    ].filter((p): p is string => p !== null)
    lines.push(`  quota left: ${parts.join(', ') || 'no limits'}`)
  } else if (headroomError) {
    lines.push(`  quota: could not read (${headroomError})`)
  }
  if (!b && !headroom) {
    lines.push(
      '  no quota and no budget: this pool does not grow (pool-set --budget, or a recipe capacity step)'
    )
  }
  return lines
}
