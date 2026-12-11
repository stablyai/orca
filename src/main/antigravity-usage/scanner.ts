import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import { realpath } from 'node:fs/promises'
import { parseWslUncPath, toWindowsWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  wslGatedStat,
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
import { discoverSources, fingerprint, type Source } from './conversation-sources'
import { readConversationDatabase } from './conversation-database'
import type { MeasuredCall } from './measured-calls'
import {
  antigravitySiblingTranscriptPath,
  isAntigravityFullTranscriptPath
} from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { mergeMeasuredCalls, meterKey } from './merge-measured-calls'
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
      const meta = join(source.root, 'conversations', `${source.id}.meta`)
      if ((await wslGatedStat(meta, 'scan')).size <= 65536) {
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

function transcriptReadings(
  series: CachedConversation[],
  bySeries: Map<string, CachedConversation[]>
) {
  const first = series[0]
  const calls = series.flatMap((part) => part.calls)
  if (first.database || isAntigravityFullTranscriptPath(first.path)) {
    return calls
  }
  const sibling = antigravitySiblingTranscriptPath(first.path)
  // Full and compact transcripts can split the same step at different chunk boundaries.
  const full = sibling && bySeries.get(first.series ? dirname(sibling) : sibling)
  if (!full) {
    return calls
  }
  const namedSteps = Map.groupBy(
    full.flatMap((part) => part.calls.filter((call) => call.ids.length)),
    (call) => call.stepIndex
  )
  return calls.filter((call) => {
    if (call.ids.length || call.stepIndex === undefined) {
      return true
    }
    const candidates = namedSteps.get(call.stepIndex)
    // The compact sibling can repeat one of several named responses with the step's creation time.
    return (
      !candidates ||
      !candidates.some((named) => named.ids[0] !== candidates[0].ids[0]) ||
      !candidates.some(
        (named) =>
          meterKey(named) === meterKey(call) &&
          (!named.model || !call.model || named.model === call.model)
      )
    )
  })
}

export async function scanAntigravityUsage(
  roots: string[],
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
          record = await readSource(source, prior, budget)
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
        current.set(source.path, record)
        retained.push(record)
      }
    }
    const records = [...readable, ...retained]
    const bySeries = Map.groupBy(records, (record) => record.series ?? record.path)
    const layers = Array.from(bySeries.values(), (series) => transcriptReadings(series, bySeries))
    const cwd = records.find((record) => record.cwd)?.cwd ?? null
    for (const call of mergeMeasuredCalls(layers)) {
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
