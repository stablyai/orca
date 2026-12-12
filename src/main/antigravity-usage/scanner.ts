import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import { realpath } from 'node:fs/promises'
import { parseWslUncPath, toWindowsWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  wslGatedLstat,
  wslGatedReadFile
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  openCodeWslPath,
  openCodeWslClient
} from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { dirname, join, sep } from 'node:path'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { createUsageEventAggregation } from '../usage/rollups/usage-event-aggregation'
import type { UsageAttributedEventFields } from '../usage/rollups/usage-rollup-records'
import { attributeUsageEvent } from '../usage/worktree-attribution/usage-event-attribution'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import {
  UsageScanReadBudget,
  createUsageScanCheckpointClock
} from '../usage/source-input/usage-scan-pacing'
import {
  discoverSources,
  fallbackChunks,
  fingerprint,
  type ConversationRoots,
  type Source
} from './conversation-sources'
import { readConversationDatabase } from './conversation-database'
import { validCall, type ConversationReadings } from './measured-calls'
import { indexCoverage } from './generation-coverage'
import { resolveConversation } from './merge-measured-calls'
import { readTranscript } from './transcript'

export type CachedConversation = Awaited<ReturnType<typeof fingerprint>> &
  Source &
  ConversationReadings

const aggregation = createUsageEventAggregation<UsageAttributedEventFields, Record<never, never>>({
  metric: { empty: () => ({}), fromEvent: () => ({}), fold: () => {} },
  cloneSessionForMerge: (session) => structuredClone(session)
})

async function readSource(
  source: Source,
  cached: CachedConversation | undefined,
  budget: UsageScanReadBudget
) {
  const stamp = await fingerprint(source)
  if (!stamp) {
    return null
  }
  if (
    cached &&
    cached.chunkFingerprint === stamp.chunkFingerprint &&
    cached.mtimeMs === stamp.mtimeMs &&
    cached.size === stamp.size &&
    cached.walSize === stamp.walSize &&
    cached.walMtimeMs === stamp.walMtimeMs
  ) {
    return { ...cached, ...source, cwd: source.cwd ?? cached.cwd }
  }
  const wsl = source.database ? openCodeWslPath(source.path) : null
  let readings: ConversationReadings
  if (wsl) {
    const client = await openCodeWslClient(wsl.distro, source.path)
    readings = await client.readAntigravityUsage(wsl.linuxPath)
  } else if (source.database) {
    readings = readConversationDatabase(source.path)
  } else {
    readings = { calls: await readTranscript(source), ancestorIds: [] }
  }
  await budget.consume(stamp.size + stamp.walSize)
  return { ...source, ...stamp, ...readings }
}

async function conversationCwd(source: Source): Promise<string | null> {
  let cwd = source.cwd
  if (!cwd) {
    try {
      const directory = join(source.root, 'conversations')
      if (!(await wslGatedLstat(directory, 'scan')).isDirectory()) {
        return null
      }
      const meta = join(directory, `${source.id}.meta`)
      const stat = await wslGatedLstat(meta, 'scan')
      if (stat.isFile() && stat.size <= 65536) {
        const value = parseJsonObject(await wslGatedReadFile(meta, 'utf8', 'scan'))?.cwd
        if (typeof value === 'string') {
          cwd = value
        }
      }
    } catch {
      /* A transcript can outlive its workspace metadata. */
    }
  }
  if (!cwd) {
    return null
  }
  const share = parseWslUncPath(source.root)
  if (share && cwd.startsWith('/')) {
    return toWindowsWslUncPath(cwd, share.distro)
  }
  return realpath(cwd).catch(() => cwd)
}

function validSnapshot(entry: CachedConversation) {
  return (
    typeof entry.path === 'string' &&
    typeof entry.root === 'string' &&
    typeof entry.id === 'string' &&
    typeof entry.database === 'boolean' &&
    (entry.cwd === null || typeof entry.cwd === 'string') &&
    Number.isFinite(new Date(Math.max(entry.mtimeMs, entry.walMtimeMs)).getTime()) &&
    Array.isArray(entry.ancestorIds) &&
    entry.ancestorIds.every((id) => typeof id === 'string') &&
    Array.isArray(entry.calls) &&
    entry.calls.every(validCall)
  )
}

async function readWithFallback(
  source: Source,
  cached: Map<string, CachedConversation>,
  budget: UsageScanReadBudget
): Promise<CachedConversation | undefined> {
  const prior = cached.get(source.path)
  try {
    return (await readSource(source, prior, budget)) ?? undefined
  } catch (error) {
    const chunks = await fallbackChunks(source)
    if (chunks) {
      const backup = await readWithFallback(chunks, cached, budget)
      if (backup) {
        return backup
      }
    }
    return isMissingTranscriptPathError(error) ? undefined : prior
  }
}

export async function scanAntigravityUsage(
  { roots, listedSlotParents }: ConversationRoots,
  worktrees: UsageScanWorktreeRef[],
  previous: CachedConversation[],
  progress: (count: number) => void,
  checkpoint: (sources: CachedConversation[]) => Promise<void>
) {
  const unavailable = new Set<string>()
  const groups = await discoverSources(roots, unavailable)
  const cached = new Map(previous.filter(validSnapshot).map((entry) => [entry.path, entry]))
  const offline = new Set<string>()
  const onlineRoots = new Set(roots)
  for (const entry of cached.values()) {
    if (!onlineRoots.has(entry.root) && listedSlotParents.has(dirname(entry.root))) {
      continue
    }
    if (
      !onlineRoots.has(entry.root) ||
      [...unavailable].some((dir) => entry.path === dir || entry.path.startsWith(dir + sep))
    ) {
      offline.add(entry.path)
      const group = groups.get(entry.id) ?? []
      group.push(entry)
      groups.set(entry.id, group)
    }
  }
  const current = new Map<string, CachedConversation>()
  const resolver = await createUsageWorktreeResolver(worktrees)
  const budget = new UsageScanReadBudget()
  const due = createUsageScanCheckpointClock()
  const accumulator = aggregation.createAccumulator()
  for (const sources of groups.values()) {
    const workspaces = new Map<string, string | null>()
    for (const source of sources) {
      const record = offline.has(source.path)
        ? cached.get(source.path)
        : await readWithFallback(source, cached, budget)
      if (!record) {
        continue
      }
      if (record.calls.length && record !== cached.get(record.path)) {
        if (!workspaces.has(source.root)) {
          workspaces.set(source.root, await conversationCwd(source))
        }
        record.cwd = workspaces.get(source.root) ?? record.cwd
      }
      current.set(record.path, record)
    }
    progress(1)
    if (due()) {
      await checkpoint([...new Map([...cached, ...current]).values()])
    }
  }

  // Forks copy responses. Visit ancestors first so only a surviving owner contributes.
  const conversations = Array.from(
    Map.groupBy(current.values(), (record) => record.id),
    ([sessionId, records]) => ({
      sessionId,
      records: records.sort((a, b) => a.path.localeCompare(b.path)),
      depth: Math.max(...records.map((record) => record.ancestorIds.length))
    })
  )
  conversations.sort((a, b) => a.depth - b.depth || a.sessionId.localeCompare(b.sessionId))
  const covered = indexCoverage(current.values())
  const recorded = new Set<string>()
  for (const { sessionId, records } of conversations) {
    const fallbackCwd = records.find((record) => record.cwd)?.cwd ?? null
    for (const call of resolveConversation(records, covered)) {
      if (call.responseId) {
        if (recorded.has(call.responseId)) {
          continue
        }
        recorded.add(call.responseId)
      }
      const event = attributeUsageEvent(
        { ...call, sessionId, cwd: call.cwd ?? fallbackCwd },
        resolver
      )
      if (event) {
        accumulator.add(event)
      }
    }
  }
  return { ...accumulator.finalize(), sources: [...current.values()] }
}
