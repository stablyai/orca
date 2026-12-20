import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type { UsageAttributedEventFields } from '../usage/rollups/usage-rollup-records'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { UsageScanReadBudget } from '../usage/source-input/usage-scan-pacing'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import {
  createUsageWorktreeResolver,
  type UsageWorktreeResolver
} from '../usage/worktree-attribution/usage-worktree-resolver'
import { createLumoUsageLineParser } from './lumo-usage-record-parser'
import type {
  LumoUsageDailyAggregate,
  LumoUsageMetric,
  LumoUsagePersistedFile,
  LumoUsageSession
} from './types'

const aggregation = createUsageEventAggregation<UsageAttributedEventFields, LumoUsageMetric>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => structuredClone(session)
})

async function sessionEntries(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (isMissingTranscriptPathError(error)) {
      return []
    }
    throw error
  }
}

async function* sessionFiles(directory: string, depth = 0): AsyncGenerator<string> {
  for (const entry of await sessionEntries(directory)) {
    const path = join(directory, entry.name)
    if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      yield path
    } else if (
      entry.isDirectory() &&
      (depth === 0 || (depth === 1 && entry.name === 'subagents'))
    ) {
      yield* sessionFiles(path, depth + 1)
    }
  }
}

async function readUsageFile(
  path: string,
  previous: LumoUsagePersistedFile | undefined,
  resolveWorktree: UsageWorktreeResolver
): Promise<LumoUsagePersistedFile | null> {
  try {
    const stats = await lstat(path)
    if (!stats.isFile()) {
      return null
    }
    const { size, mtimeMs } = stats
    if (
      previous?.size === size &&
      previous.mtimeMs === mtimeMs &&
      Array.isArray(previous.sessions) &&
      Array.isArray(previous.dailyAggregates)
    ) {
      return previous
    }
    const accumulator = aggregation.createAccumulator()
    const parseLine = createLumoUsageLineParser()
    await visitJsonlLinesFromOffset(path, 0, (line, _endOffset, terminated) => {
      const event = terminated ? parseLine(line) : null
      if (!event) {
        return
      }
      const attributed = attributeUsageEvent(event, resolveWorktree)
      if (attributed) {
        accumulator.add(attributed)
      }
    })
    return { path, size, mtimeMs, ...accumulator.finalize() }
  } catch (error) {
    if (isMissingTranscriptPathError(error)) {
      return null
    }
    throw error
  }
}

export async function scanLumoUsageFiles(
  worktrees: UsageScanWorktreeRef[],
  previousProcessedFiles: LumoUsagePersistedFile[] = [],
  onFilesScanned?: (count: number) => void
) {
  const home = resolveAbsoluteDirOverride(process.env.LUMO_HOME, join(homedir(), '.lumo'))
  const resolveWorktree = await createUsageWorktreeResolver(worktrees)
  const previousByPath = new Map(previousProcessedFiles.map((file) => [file.path, file]))
  const processedFiles: LumoUsagePersistedFile[] = []
  const sessions = new Map<string, LumoUsageSession>()
  const daily = new Map<string, LumoUsageDailyAggregate>()
  const budget = new UsageScanReadBudget()
  for await (const path of sessionFiles(join(home, 'sessions'))) {
    const previous = previousByPath.get(path)
    const file = await readUsageFile(path, previous, resolveWorktree)
    if (!file) {
      continue
    }
    if (file !== previous) {
      onFilesScanned?.(1)
      await budget.consume(file.size)
    }
    processedFiles.push(file)
    aggregation.mergeSessions(sessions, file.sessions)
    aggregation.mergeDailyAggregates(daily, file.dailyAggregates)
  }
  return {
    processedFiles,
    sessions: aggregation.finalizeSessions(sessions),
    dailyAggregates: aggregation.sortDailyAggregates(daily)
  }
}
