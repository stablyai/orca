// Async cached view.json reading (with last-good retention), SUBAGENT_STATE_KILLED reconciliation
// (flat + nested v1/ IDs), and remote-anchor snapshot construction.

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { RawSwarmBoardLine } from '../../shared/antigravity-swarm/antigravity-swarm-channels'
import {
  summarizeSwarmTranscriptLines,
  type SwarmTranscriptSummary
} from '../../shared/antigravity-swarm/antigravity-swarm-transcript-summary'
import type {
  SwarmBoardMessage,
  SwarmMember,
  SwarmNarratorState,
  SwarmRawFiles,
  SwarmSnapshot,
  SwarmSourceAnchor
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  parseRawSwarmViewJson,
  SWARM_VIEW_MAX_BYTES,
  type ParsedSwarmRoster
} from '../../shared/antigravity-swarm/antigravity-swarm-view-sanitize'
import {
  readBoundedTranscriptLines,
  readUndeliveredStopNotices,
  type RacyStatTextCache
} from './antigravity-swarm-file-io'
import {
  isValidSwarmConversationId,
  resolveBrainSubpath,
  type LocatedSwarm
} from './antigravity-swarm-paths'

const MAX_SUBAGENT_META_BYTES = 16 * 1024
export const MAX_VIEW_CACHE_ENTRIES = 64

export type CachedViewEntry = {
  statKey: string
  error: '' | 'invalid' | 'too_large'
  good: { raw: Record<string, unknown>; mtime: number; statKey: string } | null
}

export type BuiltSwarmState = {
  snapshot: SwarmSnapshot
  allMessages: SwarmBoardMessage[]
  listedFramePaths: Set<string>
  rawFiles: SwarmRawFiles
}

export function sha256Short(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 32)
}

export function pickNarratorName(roster: ParsedSwarmRoster): string | null {
  let live: { name: string; rank: number } | null = null
  let dead: { name: string; rank: number } | null = null
  for (const member of Object.values(roster.members)) {
    if (member.narratorRank < 0) {
      continue
    }
    if (member.killed) {
      if (!dead || member.narratorRank > dead.rank) {
        dead = { name: member.name, rank: member.narratorRank }
      }
    } else if (!live || member.narratorRank > live.rank) {
      live = { name: member.name, rank: member.narratorRank }
    }
  }
  return (live ?? dead)?.name ?? null
}

export function computeNarratorState(member: SwarmMember | null): SwarmNarratorState {
  if (!member) {
    return 'absent'
  }
  if (member.killed) {
    return 'killed'
  }
  if (member.failure) {
    return 'paused'
  }
  return member.status === 'waiting' ? 'waiting' : 'working'
}

export async function readSubagentKilled(
  textCache: RacyStatTextCache,
  brainDir: string,
  rootConvId: string,
  childConvId: string
): Promise<boolean> {
  if (!childConvId || !isValidSwarmConversationId(childConvId)) {
    return false
  }
  const segments = childConvId.split('/')
  const leaf = segments.pop() ?? ''
  if (!leaf) {
    return false
  }
  const metaPath = resolveBrainSubpath(
    brainDir,
    rootConvId,
    '.system_generated',
    'subagents',
    ...segments,
    `${leaf}.json`
  )
  if (!metaPath) {
    return false
  }
  const read = await textCache.read(brainDir, metaPath, MAX_SUBAGENT_META_BYTES)
  if (read.kind !== 'ok') {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(read.text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'state' in parsed) {
      return (
        typeof parsed.state === 'string' &&
        parsed.state.trim().toUpperCase() === 'SUBAGENT_STATE_KILLED'
      )
    }
  } catch {
    // ignore malformed metadata
  }
  return false
}

export async function readViewWithCache(
  textCache: RacyStatTextCache,
  viewCache: Map<string, CachedViewEntry>,
  located: LocatedSwarm,
  narratorConvId: string,
  maxEntries = MAX_VIEW_CACHE_ENTRIES
): Promise<{
  raw: Record<string, unknown> | null
  mtime: number
  error: '' | 'invalid' | 'too_large'
  rawText: string
  etagPart: string
}> {
  const cacheKey = `${located.brainDir}\0${located.swarmRootConvId}`
  let viewPath = join(located.swarmDir, 'view.json')
  let read = await textCache.read(located.brainDir, viewPath, SWARM_VIEW_MAX_BYTES)
  if (read.kind === 'missing' && narratorConvId && isValidSwarmConversationId(narratorConvId)) {
    const altPath = resolveBrainSubpath(located.brainDir, narratorConvId, 'swarm_view', 'view.json')
    if (altPath) {
      const altRead = await textCache.read(located.brainDir, altPath, SWARM_VIEW_MAX_BYTES)
      if (altRead.kind !== 'missing') {
        viewPath = altPath
        read = altRead
      }
    }
  }
  if (read.kind === 'missing') {
    viewCache.delete(cacheKey)
    return { raw: null, mtime: 0, error: '', rawText: '', etagPart: 'missing' }
  }
  const statKey =
    read.kind === 'ok'
      ? `${viewPath}|${read.mtimeMs}:${read.size}:${read.ino}:${read.stat.contentHash ?? ''}`
      : `${viewPath}|${read.kind}`
  const prev = viewCache.get(cacheKey)
  if (prev && prev.statKey === statKey) {
    viewCache.delete(cacheKey)
    viewCache.set(cacheKey, prev)
    const goodPart = prev.good ? `good:${prev.good.statKey}` : 'noview'
    return {
      raw: prev.good?.raw ?? null,
      mtime: prev.good?.mtime ?? 0,
      error: prev.error,
      rawText: read.kind === 'ok' ? read.text : '',
      etagPart: `${statKey}|${prev.error}|${goodPart}`
    }
  }
  let error: '' | 'invalid' | 'too_large' = ''
  let good = prev?.good ?? null
  if (read.kind === 'too_large') {
    error = 'too_large'
  } else if (read.kind === 'ok') {
    const parsed = parseRawSwarmViewJson(read.text)
    if (parsed.ok) {
      good = { raw: parsed.value, mtime: read.mtimeMs, statKey }
    } else {
      error = parsed.error
    }
  } else {
    error = 'invalid'
  }
  viewCache.delete(cacheKey)
  viewCache.set(cacheKey, { statKey, error, good })
  while (viewCache.size > maxEntries) {
    const oldest = viewCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    viewCache.delete(oldest)
  }
  const goodPart = good ? `good:${good.statKey}` : 'noview'
  return {
    raw: good?.raw ?? null,
    mtime: good?.mtime ?? 0,
    error,
    rawText: read.kind === 'ok' ? read.text : '',
    etagPart: `${statKey}|${error}|${goodPart}`
  }
}

export function parseRawBoardLines(lines: readonly string[]): RawSwarmBoardLine[] {
  const out: RawSwarmBoardLine[] = []
  for (const line of lines) {
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push(parsed)
      }
    } catch {
      // Torn trailing line will complete on the next poll.
    }
  }
  return out
}

export async function summarizeMemberTranscriptOnDisk(
  brainDir: string,
  convId: string
): Promise<{ summary: SwarmTranscriptSummary | null; key: string }> {
  if (!convId || !isValidSwarmConversationId(convId)) {
    return { summary: null, key: '-' }
  }
  const trPath = resolveBrainSubpath(
    brainDir,
    convId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  )
  const trRead = trPath ? await readBoundedTranscriptLines(brainDir, trPath) : null
  if (!trRead) {
    return { summary: null, key: '-' }
  }
  const msgDir = resolveBrainSubpath(brainDir, convId, '.system_generated', 'messages')
  const stops = msgDir ? await readUndeliveredStopNotices(brainDir, msgDir) : []
  const summary = summarizeSwarmTranscriptLines(
    trRead.lines,
    trRead.lines.length,
    trRead.mtimeMs,
    stops
  )
  const key = `${trRead.mtimeMs}:${trRead.size}:${trRead.ino}:${summary.bgCommands.map(([id]) => id).join(',')}`
  return { summary, key }
}

export function buildRemoteAnchorState(
  swarmRootConvId: string,
  sourceAnchor: SwarmSourceAnchor
): BuiltSwarmState {
  const rosterKey = sha256Short(`remote:${sourceAnchor.backend}:${sourceAnchor.swarmId}`)
  const etag = sha256Short(
    `remote:${sourceAnchor.backend}:${sourceAnchor.swarmId}:${sourceAnchor.db}`
  )
  return {
    snapshot: {
      id: swarmRootConvId,
      title: '',
      sourceAnchor,
      etag,
      rosterKey,
      head: 0,
      members: [],
      messages: [],
      messagesOffset: 0,
      totalMessages: 0,
      nonControlCount: 0,
      firstPostTs: null,
      channels: [],
      edges: [],
      narrator: null,
      narratorState: 'absent',
      view: null,
      viewError: '',
      viewMtime: 0,
      plan: null,
      frames: [],
      systemAttention: []
    },
    allMessages: [],
    listedFramePaths: new Set(),
    rawFiles: { members: '', board: '', view: '', plan: '' }
  }
}
