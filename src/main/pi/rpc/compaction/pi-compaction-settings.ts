import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'

export const PI_DEFAULT_RESERVE_TOKENS = 16_384
export const PI_BACKGROUND_COMPACTION_TRIGGER_RATIO = 0.65

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function nonNegativeSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function readModelOverrideReserve(
  compaction: Record<string, unknown> | null,
  modelKey: string | undefined
): number | undefined {
  const overrides = compaction && modelKey ? asRecord(compaction.modelOverrides) : null
  return nonNegativeSafeInt(
    overrides && modelKey ? asRecord(overrides[modelKey])?.reserveTokens : undefined
  )
}

/** Resolves Pi's auto-compaction trigger threshold (`contextWindow - reserveTokens`) using Pi's
 *  recursive global + project settings precedence; returns null when disabled or too small. */
export function resolvePiCompactionPoint(input: {
  contextWindow: number
  modelKey?: string
  globalSettings?: unknown
  projectSettings?: unknown
}): number | null {
  if (!Number.isFinite(input.contextWindow) || input.contextWindow <= 0) {
    return null
  }
  const globalC = asRecord(asRecord(input.globalSettings)?.compaction)
  const projectC = asRecord(asRecord(input.projectSettings)?.compaction)
  const enabled =
    typeof projectC?.enabled === 'boolean'
      ? projectC.enabled
      : typeof globalC?.enabled === 'boolean'
        ? globalC.enabled
        : true
  if (!enabled) {
    return null
  }
  const reserveTokens =
    readModelOverrideReserve(projectC, input.modelKey) ??
    readModelOverrideReserve(globalC, input.modelKey) ??
    nonNegativeSafeInt(projectC?.reserveTokens) ??
    nonNegativeSafeInt(globalC?.reserveTokens) ??
    PI_DEFAULT_RESERVE_TOKENS
  const point = input.contextWindow - reserveTokens
  return point > 0 ? point : null
}

export function piBackgroundCompactionTriggerTokens(compactionPoint: number): number {
  return Math.floor(compactionPoint * PI_BACKGROUND_COMPACTION_TRIGGER_RATIO)
}

const readJsonFile = (path: string): Promise<unknown> =>
  readFile(path, 'utf8').then(
    (raw) => {
      try {
        return parseJsonWithoutByteOrderMark(raw)
      } catch {
        return undefined
      }
    },
    () => undefined
  )

export async function readPiCompactionPoint(input: {
  agentDir?: string
  cwd: string
  contextWindow: number
  modelKey?: string
}): Promise<number | null> {
  const [globalSettings, projectSettings] = await Promise.all([
    input.agentDir
      ? readJsonFile(join(input.agentDir, 'settings.json'))
      : Promise.resolve(undefined),
    readJsonFile(join(input.cwd, '.pi', 'settings.json'))
  ])
  return resolvePiCompactionPoint({ ...input, globalSettings, projectSettings })
}

/** Walks parent pointers inside only the lines appended by the helper process; the first parent ID
 *  absent from the appended IDs is the exact leaf from the original snapshot. */
export function resolveAppendedCompactionLeafId(appendedTail: string): string | null {
  const appendedIds = new Set<string>()
  const parents = new Map<string, string | null>()
  let cursor: string | null = null
  for (const line of appendedTail.split('\n')) {
    if (!line.trim()) {
      continue
    }
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asRecord(JSON.parse(line))
    } catch {
      continue
    }
    if (!parsed) {
      continue
    }
    const parentId = typeof parsed.parentId === 'string' ? parsed.parentId : null
    if (typeof parsed.id === 'string') {
      appendedIds.add(parsed.id)
      parents.set(parsed.id, parentId)
    }
    if (parsed.type === 'compaction') {
      cursor = parentId
    }
  }
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor)) {
    if (!appendedIds.has(cursor)) {
      return cursor
    }
    seen.add(cursor)
    cursor = parents.get(cursor) ?? null
  }
  return null
}
