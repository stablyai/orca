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
  fingerprint,
  type ConversationRoots,
  type Source
} from './conversation-sources'
import { readConversationDatabase } from './conversation-database'
import { mergeConversationCalls, type MeasuredCall } from './measured-calls'
import { meterValues, sameMeter } from './token-meter'
import { readTranscript } from './transcript'

export type CachedConversation = Awaited<ReturnType<typeof fingerprint>> &
  Source & {
    calls: MeasuredCall[]
  }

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
    Array.isArray(cached.calls) &&
    cached.mtimeMs === stamp.mtimeMs &&
    cached.size === stamp.size &&
    cached.walSize === stamp.walSize &&
    cached.walMtimeMs === stamp.walMtimeMs
  ) {
    return { ...cached, ...source, cwd: source.cwd ?? cached.cwd }
  }
  const fallback = new Date(Math.max(stamp.mtimeMs, stamp.walMtimeMs)).toISOString()
  const wsl = source.database ? openCodeWslPath(source.path) : null
  let calls: MeasuredCall[]
  if (wsl) {
    const client = await openCodeWslClient(wsl.distro, source.path)
    calls = await client.readAntigravityUsage(wsl.linuxPath, fallback)
  } else if (source.database) {
    calls = readConversationDatabase(source.path, fallback)
  } else {
    calls = await readTranscript(source.path, fallback)
  }
  await budget.consume(stamp.size + stamp.walSize)
  return { ...source, ...stamp, calls }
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

// Only a unique anonymous revision of the same log step can supersede a database meter.
function trackRevisions(record: CachedConversation, prior: CachedConversation, offline: boolean) {
  const previous = Map.groupBy(prior.calls, (call) => call.stepIndex)
  const current = Map.groupBy(record.calls, (call) => call.stepIndex)
  for (const [index, rows] of current) {
    const before = previous.get(index)
    if (index === undefined || rows.length !== 1 || before?.length !== 1) {
      continue
    }
    const [old] = before
    const [call] = rows
    if (!old.ids.length && !call.ids.length && old.model === call.model) {
      call.previousMeter = old.previousMeter ?? (offline ? meterValues(old) : undefined)
    }
  }
}

// Restrict a revision to the database and step that supplied the original reading.
function collectRevisions(
  records: CachedConversation[],
  cached: Map<string, CachedConversation>,
  retained: CachedConversation[]
) {
  const revisions = new Map<MeasuredCall[], Map<number, MeasuredCall>>()
  for (const group of Map.groupBy(records, (record) => record.root).values()) {
    const database = group.find((record) => record.database)
    const offline = database !== undefined && retained.includes(database)
    let byStep: Map<number | undefined, MeasuredCall[]> | undefined
    for (const record of group) {
      if (record.database) {
        continue
      }
      const prior = cached.get(record.path)
      if (
        database &&
        prior &&
        record.calls !== prior.calls &&
        (offline || prior.calls.some((call) => call.previousMeter))
      ) {
        trackRevisions(record, prior, offline)
      }
      if (!record.calls.some((call) => call.previousMeter)) {
        continue
      }
      const steps = (byStep ??= Map.groupBy(database?.calls ?? [], (call) => call.stepIndex))
      record.calls = record.calls.map((call) => {
        if (!call.previousMeter || call.stepIndex === undefined) {
          return call
        }
        const matches = steps.get(call.stepIndex)
        const step = matches?.length === 1 ? matches[0] : undefined
        if (
          !database ||
          !step ||
          sameMeter(step, call) ||
          !sameMeter(step, call.previousMeter) ||
          (step.model && call.model && step.model !== call.model)
        ) {
          return { ...call, previousMeter: undefined }
        }
        const changes = revisions.get(database.calls) ?? new Map<number, MeasuredCall>()
        changes.set(call.stepIndex, call)
        revisions.set(database.calls, changes)
        return call
      })
    }
  }
  return revisions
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
  const cached = new Map(previous.map((entry) => [entry.path, entry]))
  const offline = new Set<string>()
  const onlineRoots = new Set(roots)
  for (const entry of previous) {
    if (!onlineRoots.has(entry.root) && listedSlotParents.has(dirname(entry.root))) {
      continue
    }
    if (
      !onlineRoots.has(entry.root) ||
      [...unavailable].some((dir) => entry.path.startsWith(dir + sep))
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
  const recorded = new Set<string>()
  for (const [sessionId, sources] of groups) {
    const readable: CachedConversation[] = []
    const retained: CachedConversation[] = []
    const workspaces = new Map<string, Promise<string | null>>()
    for (const source of sources.sort((a, b) => Number(b.database) - Number(a.database))) {
      const prior = cached.get(source.path)
      let record = prior
      if (!offline.has(source.path)) {
        try {
          const result = await readSource(source, prior, budget)
          if (!result) {
            continue
          }
          record = result
          if (record.calls.length) {
            let workspace = workspaces.get(source.root)
            if (!workspace) {
              workspace = conversationCwd(source)
              workspaces.set(source.root, workspace)
            }
            record.cwd = (await workspace) ?? record.cwd
            readable.push(record)
          }
          current.set(source.path, record)
          continue
        } catch (error) {
          if (isMissingTranscriptPathError(error)) {
            continue
          }
        }
      }
      if (record) {
        const snapshot = { ...record }
        current.set(source.path, snapshot)
        retained.push(snapshot)
      }
    }
    const records = [...readable, ...retained]
    const revisions = collectRevisions(records, cached, retained)
    const series = Map.groupBy(records, (record) => record.series ?? record.path)
    const layers = Array.from(series.values(), (parts) =>
      parts.length === 1 ? parts[0].calls : parts.flatMap((part) => part.calls)
    )
    const cwd = records.find((record) => record.cwd)?.cwd ?? null
    for (const call of mergeConversationCalls(layers, revisions)) {
      const responseIds = call.ids.filter((id) => id.startsWith('11:'))
      const counted = responseIds.some((id) => recorded.has(id))
      for (const id of responseIds) {
        recorded.add(id)
      }
      if (!counted) {
        const event = attributeUsageEvent({ ...call, sessionId, cwd }, resolver)
        if (event) {
          accumulator.add(event)
        }
      }
    }
    progress(1)
    if (due()) {
      await checkpoint([...new Map([...cached, ...current]).values()])
    }
  }
  return { ...accumulator.finalize(), sources: [...current.values()] }
}
