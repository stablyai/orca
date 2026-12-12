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
  type CachedConversation,
  type Source
} from './conversation-sources'
import { readConversationDatabase } from './conversation-database'
import { validCall, type ConversationReadings } from './measured-calls'
import { conversationUsage, sourcePriority } from './conversation-links'
import { readTranscript } from './transcript'

export type { CachedConversation } from './conversation-sources'

type ReasoningCoverage = { reasoningIncomplete?: boolean }

const aggregation = createUsageEventAggregation<
  UsageAttributedEventFields & ReasoningCoverage,
  ReasoningCoverage
>({
  metric: {
    empty: () => ({}),
    fromEvent: (event) => (event.reasoningIncomplete ? { reasoningIncomplete: true } : {}),
    fold: (target, source) => {
      if (source.reasoningIncomplete) {
        target.reasoningIncomplete = true
      }
    }
  },
  cloneSessionForMerge: (session) => structuredClone(session)
})

type ReadOptions = { budget: UsageScanReadBudget; force: boolean; signal?: AbortSignal }

async function readSource(
  source: Source,
  cached: CachedConversation | undefined,
  { budget, force, signal }: ReadOptions
): Promise<CachedConversation | null> {
  const stamp = await fingerprint(source)
  if (!stamp) {
    return null
  }
  if (
    !force &&
    cached &&
    !cached.incomplete &&
    cached.fileIdentity === stamp.fileIdentity &&
    cached.mtimeMs === stamp.mtimeMs &&
    cached.size === stamp.size &&
    cached.walSize === stamp.walSize &&
    cached.walMtimeMs === stamp.walMtimeMs
  ) {
    return { ...cached, ...source }
  }
  const wsl = source.database ? openCodeWslPath(source.path) : null
  let readings: ConversationReadings
  if (wsl) {
    const client = await openCodeWslClient(wsl.distro, source.path, signal)
    readings = await client.readAntigravityUsage(wsl.linuxPath, signal)
  } else if (source.database) {
    readings = readConversationDatabase(source.path)
  } else {
    readings = { ...(await readTranscript(source)), ancestorIds: [] }
  }
  signal?.throwIfAborted()
  await budget.consume(stamp.size + stamp.walSize)
  return { ...source, ...stamp, ...readings }
}

async function conversationCwd(source: Source, previous: string | null): Promise<string | null> {
  let cwd = source.cwd
  if (!cwd) {
    try {
      const directory = join(source.root, 'conversations')
      if (!(await wslGatedLstat(directory, 'scan')).isDirectory()) {
        return source.workspaceUnavailable ? previous : null
      }
      const meta = join(directory, `${source.id}.meta`)
      const stat = await wslGatedLstat(meta, 'scan')
      if (stat.isFile() && stat.size <= 65536) {
        const value = parseJsonObject(await wslGatedReadFile(meta, 'utf8', 'scan'))?.cwd
        if (typeof value === 'string') {
          cwd = value
        }
      }
    } catch (error) {
      if (source.workspaceUnavailable || !isMissingTranscriptPathError(error)) {
        return previous
      }
    }
  }
  if (!cwd) {
    return source.workspaceUnavailable ? previous : null
  }
  const share = parseWslUncPath(source.root)
  if (share && cwd.startsWith('/')) {
    return toWindowsWslUncPath(cwd, share.distro)
  }
  return realpath(cwd).catch(() => cwd)
}

function validSnapshot(entry: CachedConversation) {
  return (
    !!entry &&
    typeof entry.path === 'string' &&
    typeof entry.root === 'string' &&
    typeof entry.id === 'string' &&
    typeof entry.database === 'boolean' &&
    (entry.cwd === null || typeof entry.cwd === 'string') &&
    [entry.mtimeMs, entry.walMtimeMs].every(
      (value) => Number.isFinite(value) && Math.abs(value) <= 8.64e15
    ) &&
    [entry.size, entry.walSize].every((value) => Number.isSafeInteger(value) && value >= 0) &&
    (entry.fileIdentity === undefined || typeof entry.fileIdentity === 'string') &&
    (entry.incomplete === undefined || typeof entry.incomplete === 'boolean') &&
    Array.isArray(entry.ancestorIds) &&
    entry.ancestorIds.every((id) => typeof id === 'string') &&
    Array.isArray(entry.calls) &&
    entry.calls.every(validCall)
  )
}

type SourceRead =
  | { status: 'complete'; record: CachedConversation }
  | { status: 'partial'; record?: CachedConversation }

async function readCandidate(
  source: Source,
  cached: CachedConversation | undefined,
  options: ReadOptions
): Promise<SourceRead> {
  try {
    const record = await readSource(source, cached, options)
    if (record && !record.incomplete) {
      return { status: 'complete', record }
    }
    return { status: 'partial', record: cached && !cached.incomplete ? cached : (record ?? cached) }
  } catch {
    // Discovery saw this source. Even ENOENT here can be a replacement in progress.
    options.signal?.throwIfAborted()
  }
  return { status: 'partial', record: cached }
}

async function readWithFallback(
  source: Source,
  cached: Map<string, CachedConversation>,
  options: ReadOptions
): Promise<SourceRead> {
  const primary = await readCandidate(source, cached.get(source.path), options)
  if (primary.status === 'complete') {
    return primary
  }
  const chunks = await fallbackChunks(source)
  if (!chunks) {
    return primary
  }
  const backup: SourceRead =
    'unavailablePath' in chunks
      ? { status: 'partial', record: cached.get(chunks.unavailablePath) }
      : await readCandidate(chunks, cached.get(chunks.path), options)
  const prior = primary.record
  if (
    prior &&
    !prior.incomplete &&
    (!backup.record || backup.record.incomplete || backup.record.mtimeMs < prior.mtimeMs)
  ) {
    return primary
  }
  return backup.record ? backup : primary
}

export async function scanAntigravityUsage(
  { roots, listedSlotParents, unavailableSlotParents }: ConversationRoots,
  worktrees: UsageScanWorktreeRef[],
  previous: CachedConversation[],
  progress: (count: number) => void,
  checkpoint: (sources: CachedConversation[]) => Promise<void>,
  force = false,
  signal?: AbortSignal
) {
  const unavailable = new Set(unavailableSlotParents)
  const groups = await discoverSources(roots, unavailable, signal)
  const cached = new Map(previous.filter(validSnapshot).map((entry) => [entry.path, entry]))
  const pastWorkspaces = new Map<string, string>()
  const offline = new Set<string>()
  const onlineRoots = new Set(roots)
  for (const entry of cached.values()) {
    if (entry.cwd) {
      pastWorkspaces.set(join(entry.root, entry.id), entry.cwd)
    }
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
  const options = { budget: new UsageScanReadBudget(), force, signal }
  const due = createUsageScanCheckpointClock()
  for (const sources of groups.values()) {
    const workspaces = new Map<string, string | null>()
    let hasDatabase = false
    for (const source of sources.sort(sourcePriority)) {
      signal?.throwIfAborted()
      if (hasDatabase && !source.database) {
        break
      }
      let record = cached.get(source.path)
      if (!offline.has(source.path)) {
        const result = await readWithFallback(source, cached, options)
        if (result.status === 'partial') {
          unavailable.add(source.path)
        }
        record = result.record
      }
      if (!record) {
        continue
      }
      if (record.calls.length && !offline.has(source.path)) {
        if (!workspaces.has(source.root)) {
          const prior =
            cached.get(record.path)?.cwd ?? pastWorkspaces.get(join(record.root, record.id)) ?? null
          workspaces.set(source.root, await conversationCwd(source, prior))
        }
        record = { ...record, cwd: workspaces.get(source.root) ?? null }
      }
      current.set(record.path, record)
      if (record.database && record.calls.length) {
        hasDatabase = true
      }
    }
    progress(1)
    if (due()) {
      signal?.throwIfAborted()
      await checkpoint([...new Map([...cached, ...current]).values()])
    }
  }

  const { owned, coverage } = conversationUsage(current.values(), signal)
  const accumulator = aggregation.createAccumulator()
  // Only finalize after copies have supplied any missing model, time or reasoning.
  for (const { call, sessionId, cwd } of owned) {
    const timestamp = call.timestamp ?? call.trajectoryTimestamp
    if (!timestamp) {
      coverage.undated++
      continue
    }
    const event = attributeUsageEvent(
      {
        ...call,
        timestamp,
        sessionId,
        cwd,
        reasoningIncomplete: call.reasoningOutputTokens === null && call.outputTokens > 0,
        reasoningOutputTokens: call.reasoningOutputTokens ?? call.knownReasoning,
        totalTokens: call.inputTokens + call.outputTokens
      },
      resolver
    )
    if (event) {
      accumulator.add(event)
    }
  }
  return {
    ...accumulator.finalize(),
    sources: [...current.values()],
    coverage,
    incomplete: unavailable.size > 0,
    wslReadFailed: [...unavailable].some((path) => openCodeWslPath(path) !== null)
  }
}
