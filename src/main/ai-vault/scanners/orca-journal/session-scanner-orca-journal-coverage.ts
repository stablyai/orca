import { basename } from 'node:path'
import { splitOpenCodeSqliteCandidate } from '../../../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type { AiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { isCursorAcpSessionStorePath } from '../../../../shared/ai-vault/session-display/cursor-acp-session-path'
import type { SessionFileDiscovery } from '../../session-scanner-types'
import { antigravityConversationIdFromTranscriptPath } from '../antigravity/session-scanner-antigravity-paths'

export type NativePathIndex = {
  hashIds: Set<string>
  segments: Set<string>
  basenames: string[]
  // Streamed paths are matched in place so a huge history adds no copied names; stems index by hash.
  streamedPaths: string[]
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
        streamedStems: new Map()
      }
      indexByAgent.set(agent, index)
    }
    return index
  }
  for (const discovery of nativeDiscoveries) {
    const index = indexFor(discovery.agent)
    for (const file of [...discovery.files, ...(discovery.scopeFiles ?? [])]) {
      // Cursor ACP store.db rows have no searchable text; Orca's journal supplies it.
      if (discovery.agent === 'cursor' && isCursorAcpSessionStorePath(file.path)) {
        continue
      }
      recordNativePath(discovery.agent, index, file.path, false)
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

// A file-name segment or stem match is also a basename substring match, so only folders need segments.
function addStreamedNativePath(index: NativePathIndex, path: string): void {
  const at = index.streamedPaths.push(path) - 1
  const [start, end] = stemRange(path)
  const stem = stemHash(path, start, end)
  const known = index.streamedStems.get(stem)
  if (typeof known === 'object') {
    known.push(at)
  } else {
    index.streamedStems.set(stem, known === undefined ? at : [known, at])
  }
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
  const known = index.streamedStems.get(stemHash(nativeId, 0, nativeId.length))
  return (typeof known === 'number' ? [known] : (known ?? [])).some((at) => {
    const path = index.streamedPaths[at]
    const [start, end] = stemRange(path)
    return end - start === nativeId.length && path.startsWith(nativeId, start)
  })
}

function basenameStart(path: string): number {
  const posix = path.lastIndexOf('/')
  return Math.max(posix, process.platform === 'win32' ? path.lastIndexOf('\\') : -1) + 1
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
    index.streamedPaths.some((path) => path.includes(nativeId, basenameStart(path)))
  )
}
