import { basename } from 'node:path'
import { splitOpenCodeSqliteCandidate } from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type { AiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { isCursorAcpSessionStorePath } from '#shared/ai-vault/session-display/cursor-acp-session-path'
import { parseCodexRolloutThreadId } from '../../../codex/history/rollouts/codex-rollout-thread-id'
import type { SessionFileDiscovery } from '../../session-scanner-types'
import { antigravityConversationIdFromTranscriptPath } from '../antigravity/session-scanner-antigravity-paths'

type NativePathIndex = {
  hashIds: Set<string>
  segments: Set<string>
  basenames: string[]
  // Streamed paths are matched in place so a huge history adds no copied names; stems index by hash.
  streamedPaths: string[]
  streamedFallbackPaths: string[]
  streamedStems: Map<number, number | number[]>
}

export function nativeSearchableCoverage(
  nativeDiscoveries: readonly SessionFileDiscovery[],
  limitPerAgent: number,
  streamedPaths: ReadonlyMap<AiVaultAgent, readonly string[]> = new Map()
): {
  indexByAgent: Map<AiVaultAgent, NativePathIndex>
  exhaustiveByAgent: Map<AiVaultAgent, boolean>
} {
  const indexByAgent = new Map<AiVaultAgent, NativePathIndex>()
  const exhaustiveByAgent = new Map<AiVaultAgent, boolean>()
  const unlimited = !Number.isFinite(limitPerAgent)
  const indexFor = (agent: AiVaultAgent): NativePathIndex => {
    let index = indexByAgent.get(agent)
    if (!index) {
      index = {
        hashIds: new Set(),
        segments: new Set(),
        basenames: [],
        streamedPaths: [],
        streamedFallbackPaths: [],
        streamedStems: new Map()
      }
      indexByAgent.set(agent, index)
    }
    return index
  }
  for (const discovery of nativeDiscoveries) {
    const index = indexFor(discovery.agent)
    const lists = discovery.scopeFiles ? [discovery.files, discovery.scopeFiles] : [discovery.files]
    for (const files of lists) {
      for (const file of files) {
        // Cursor ACP store.db rows have no searchable text; Orca's journal supplies it.
        if (discovery.agent === 'cursor' && isCursorAcpSessionStorePath(file.path)) {
          continue
        }
        recordNativePath(discovery.agent, index, file.path, false)
      }
    }
    const exhausted =
      unlimited || (discovery.files.length < limitPerAgent && !discovery.scopeFiles?.length)
    exhaustiveByAgent.set(
      discovery.agent,
      (exhaustiveByAgent.get(discovery.agent) ?? true) && exhausted
    )
  }
  for (const [agent, paths] of streamedPaths) {
    const index = indexFor(agent)
    for (const path of paths) {
      recordNativePath(agent, index, path, true)
    }
  }
  return { indexByAgent, exhaustiveByAgent }
}

function recordNativePath(
  agent: AiVaultAgent,
  index: NativePathIndex,
  path: string,
  streamed: boolean
): void {
  if (agent === 'antigravity') {
    addAntigravityNativePath(index, path)
    return
  }
  const sqlite = splitOpenCodeSqliteCandidate(path, 'any')
  if (sqlite && !/[\\/]/.test(sqlite.sessionId)) {
    index.hashIds.add(sqlite.sessionId)
    return
  }
  if (agent === 'codex' && addCodexNativePath(index, path)) {
    return
  }
  if (agent === 'claude') {
    addClaudeNativePath(index, path, streamed)
    return
  }
  if (streamed) {
    addStreamedNativePath(index, path)
  } else {
    addNativePath(index, path)
  }
}

// Antigravity transcript basenames are generic (`transcript.jsonl`, chunks); only exact conv IDs match.
function addAntigravityNativePath(index: NativePathIndex, path: string): void {
  const conversationId = antigravityConversationIdFromTranscriptPath(path)
  if (conversationId) {
    index.segments.add(conversationId)
  }
}

// Canonical Codex rollouts embed their thread/segment UUIDs; indexing them avoids O(N*M) basename scans.
function addCodexNativePath(index: NativePathIndex, path: string): boolean {
  const name = path.slice(basenameStart(path))
  const rollout = parseCodexRolloutThreadId(name)
  if (!rollout) {
    return false
  }
  const extLength = name.slice(-10).toLowerCase() === '.jsonl.zst' ? 10 : 6
  const segmentEnd = name.length - extLength
  const segmentStart = segmentEnd - rollout.segmentId.length
  const rawSegment = name.slice(segmentStart, segmentEnd)
  const rawThread = rawSegment.slice(0, rollout.threadId.length)
  addSegmentWithLowercase(index.segments, rawThread, rollout.threadId)
  if (rawSegment.length > rawThread.length) {
    addSegmentWithLowercase(index.segments, rawSegment, rollout.segmentId)
    const rawRollout = rawSegment.slice(rawThread.length + 1)
    addSegmentWithLowercase(
      index.segments,
      rawRollout,
      rollout.segmentId.slice(rawThread.length + 1)
    )
  }
  return true
}

function addSegmentWithLowercase(segments: Set<string>, raw: string, lower: string): void {
  segments.add(raw)
  if (lower !== raw) {
    segments.add(lower)
  }
}

// Claude transcripts are `<bucket>/<sessionId>.jsonl`; exact stem matching avoids scanning uncovered rows.
function addClaudeNativePath(index: NativePathIndex, path: string, streamed: boolean): void {
  if (streamed) {
    addStreamedStem(index, path)
    return
  }
  const [start, end] = stemRange(path)
  if (end > start) {
    index.segments.add(path.slice(start, end))
  }
}

function addNativePath(index: NativePathIndex, path: string): void {
  const name = basename(path)
  index.basenames.push(name)
  const dotAt = name.lastIndexOf('.')
  index.segments.add(dotAt > 0 ? name.slice(0, dotAt) : name)
  for (const segment of path.split(/[\\/]/)) {
    if (segment) {
      index.segments.add(segment)
    }
  }
}

function addStreamedStem(index: NativePathIndex, path: string): number {
  const at = index.streamedPaths.push(path) - 1
  const [start, end] = stemRange(path)
  const stem = stemHash(path, start, end)
  const known = index.streamedStems.get(stem)
  if (typeof known === 'object') {
    known.push(at)
  } else {
    index.streamedStems.set(stem, known === undefined ? at : [known, at])
  }
  return start
}

// A file-name segment or stem match is also a basename substring match, so only folders need segments.
function addStreamedNativePath(index: NativePathIndex, path: string): void {
  const start = addStreamedStem(index, path)
  index.streamedFallbackPaths.push(path)
  const folders = path.slice(0, start).split(/[\\/]/)
  for (const segment of folders) {
    if (segment) {
      index.segments.add(segment)
    }
  }
}

function stemRange(path: string): [number, number] {
  const start = basenameStart(path)
  const dotAt = path.lastIndexOf('.')
  return [start, dotAt > start ? dotAt : path.length]
}

function stemHash(value: string, start: number, end: number): number {
  let hash = 0x811c9dc5
  for (let index = start; index < end; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193)
  }
  return hash & 0x3fffffff
}

function streamedStemMatches(index: NativePathIndex, nativeId: string): boolean {
  if (index.streamedStems.size === 0) {
    return false
  }
  const known = index.streamedStems.get(stemHash(nativeId, 0, nativeId.length))
  if (known === undefined) {
    return false
  }
  return (typeof known === 'number' ? [known] : known).some((at) => {
    const path = index.streamedPaths[at]
    const [start, end] = stemRange(path)
    return end - start === nativeId.length && path.startsWith(nativeId, start)
  })
}

function basenameStart(path: string): number {
  return Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
}

export function nativePathsCoverSession(
  index: NativePathIndex | undefined,
  nativeId: string | null
): boolean {
  if (!index || !nativeId) {
    return false
  }
  if (
    index.hashIds.has(nativeId) ||
    index.segments.has(nativeId) ||
    streamedStemMatches(index, nativeId)
  ) {
    return true
  }
  return (
    index.basenames.some((name) => name.includes(nativeId)) ||
    index.streamedFallbackPaths.some((path) => path.includes(nativeId, basenameStart(path)))
  )
}
