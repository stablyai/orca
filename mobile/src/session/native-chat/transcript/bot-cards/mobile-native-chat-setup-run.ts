import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'

const NONE: ReadonlySet<number> = new Set()

type SetupRunScan = {
  length: number
  /** Ascending row indices per `botId:runId` run, or null when no row is a Google setup card. */
  runs: ReadonlyMap<string, readonly number[]> | null
  maxIndex: number
  earlier: ReadonlySet<number>
}

const scanCache = new WeakMap<readonly NativeChatMessage[], SetupRunScan>()
const tailLineage = new WeakMap<
  readonly NativeChatMessage[],
  { from: WeakRef<readonly NativeChatMessage[]>; kept: number }
>()
const subsetLineage = new WeakMap<
  readonly NativeChatMessage[],
  WeakRef<readonly NativeChatMessage[]>
>()

/** Records that `next` matches `from`'s Google setup rows for indices `< kept`, so streaming
 *  updates inspect only the tail instead of rescanning the full transcript. */
export function noteMobileNativeChatSetupRowsTail(
  next: readonly NativeChatMessage[],
  from: readonly NativeChatMessage[],
  kept: number
): void {
  if (next !== from && kept >= 0 && kept <= from.length && kept <= next.length) {
    tailLineage.set(next, { from: new WeakRef(from), kept })
  }
}

/** Records that every Google setup row in `next` came from `from` (filter/reorder), so an empty
 *  source skips scanning `next` while any present setup card still scans for exact indices. */
export function noteMobileNativeChatSetupRowsSubset(
  next: readonly NativeChatMessage[],
  from: readonly NativeChatMessage[]
): void {
  if (next !== from) {
    subsetLineage.set(next, new WeakRef(from))
  }
}

/** The Google setup a row is a card of. */
function setupRunOf(row: NativeChatMessage): string | undefined {
  if (row.role !== 'system') {
    return undefined
  }
  for (const block of row.blocks) {
    const card = block.type === 'text' ? nativeChatBotCardOf(block) : null
    if (card?.kind === 'googleSetup') {
      return `${card.value.botId}:${card.value.runId}`
    }
  }
  return undefined
}

function buildScan(length: number, runs: Map<string, number[]> | null): SetupRunScan {
  if (!runs || runs.size === 0) {
    return { length, runs: null, maxIndex: -1, earlier: NONE }
  }
  let maxIndex = -1
  let earlier: Set<number> | null = null
  for (const indices of runs.values()) {
    const last = indices.length - 1
    if (indices[last]! > maxIndex) {
      maxIndex = indices[last]!
    }
    if (last > 0) {
      earlier ??= new Set()
      for (let i = 0; i < last; i += 1) {
        earlier.add(indices[i]!)
      }
    }
  }
  return { length, runs, maxIndex, earlier: earlier ?? NONE }
}

function fullScan(rows: readonly NativeChatMessage[]): SetupRunScan {
  let runs: Map<string, number[]> | null = null
  for (let index = 0; index < rows.length; index += 1) {
    const run = setupRunOf(rows[index]!)
    if (run === undefined) {
      continue
    }
    runs ??= new Map()
    const indices = runs.get(run)
    if (indices) {
      indices.push(index)
    } else {
      runs.set(run, [index])
    }
  }
  return buildScan(rows.length, runs)
}

function applyTail(
  rows: readonly NativeChatMessage[],
  prior: SetupRunScan,
  kept: number
): SetupRunScan {
  const dropsExisting = prior.maxIndex >= kept
  let tailRuns: [number, string][] | null = null
  for (let index = kept; index < rows.length; index += 1) {
    const run = setupRunOf(rows[index]!)
    if (run !== undefined) {
      tailRuns ??= []
      tailRuns.push([index, run])
    }
  }
  if (!dropsExisting && tailRuns === null) {
    return prior.length === rows.length ? prior : { ...prior, length: rows.length }
  }
  let runs: Map<string, number[]> | null = null
  if (prior.runs) {
    for (const [run, indices] of prior.runs) {
      const keptIndices = dropsExisting ? indices.filter((index) => index < kept) : indices.slice()
      if (keptIndices.length > 0) {
        runs ??= new Map()
        runs.set(run, keptIndices)
      }
    }
  }
  if (tailRuns) {
    for (const [index, run] of tailRuns) {
      runs ??= new Map()
      const indices = runs.get(run)
      if (indices) {
        indices.push(index)
      } else {
        runs.set(run, [index])
      }
    }
  }
  return buildScan(rows.length, runs)
}

function scanSetupRows(rows: readonly NativeChatMessage[], depth = 0): SetupRunScan {
  const cached = scanCache.get(rows)
  if (cached && cached.length === rows.length) {
    return cached
  }
  const firstSubset = subsetLineage.get(rows)?.deref()
  if (firstSubset && depth < 5) {
    let subsetRoot: readonly NativeChatMessage[] = firstSubset
    let hops = depth + 1
    while (hops < 5) {
      const parent = subsetLineage.get(subsetRoot)?.deref()
      if (!parent) {
        break
      }
      subsetRoot = parent
      hops += 1
    }
    const source = scanSetupRows(subsetRoot, hops)
    if (source.runs === null) {
      const scan: SetupRunScan = { length: rows.length, runs: null, maxIndex: -1, earlier: NONE }
      scanCache.set(rows, scan)
      return scan
    }
  }
  const tail = tailLineage.get(rows)
  if (tail) {
    const from = tail.from.deref()
    if (from && tail.kept <= from.length && tail.kept <= rows.length) {
      let prior = scanCache.get(from)
      if (!prior || prior.length !== from.length) {
        prior = tail.kept === from.length && depth < 5 ? scanSetupRows(from, depth + 1) : undefined
      }
      if (prior && prior.length === from.length) {
        const scan = applyTail(rows, prior, tail.kept)
        scanCache.set(rows, scan)
        return scan
      }
    }
  }
  const scan = fullScan(rows)
  scanCache.set(rows, scan)
  return scan
}

/** The host writes a row for every step of a setup, and the chat shows one card: each setup's newest
 *  row draws it, and the rows before that draw nothing. */
export function mobileNativeChatEarlierSetupRows(
  rows: readonly NativeChatMessage[]
): ReadonlySet<number> {
  return scanSetupRows(rows).earlier
}
