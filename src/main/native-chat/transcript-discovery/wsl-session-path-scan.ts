import type { Dirent } from 'node:fs'
import { walkSessionFiles } from '../../ai-vault/discovery/session-scanner-discovery'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  preferPlainRolloutTwin,
  rolloutTwinPath
} from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { SESSION_FILE_ID_LAYOUTS, type SessionIdLookupAgent } from './session-file-id-layouts'
import { isZstdTranscriptPath } from '../transcript-streaming/transcript-zstd-decompression'
import { wslGatedReaddir, wslGatedStat } from '../transcript-filesystem/wsl-transcript-fs-access'

type ScanWaiter = {
  sessionId: string
  resolve: (paths: string[]) => void
  reject: (error: unknown) => void
  signal?: AbortSignal
  onAbort?: () => void
}

type ScanGeneration = {
  key: string
  agent: SessionIdLookupAgent
  root: string
  includeCompressed: boolean
  controller: AbortController
  sessionIdRefCounts: Map<string, number>
  waiters: Set<ScanWaiter>
  settled: boolean
}

const inFlightScans = new Map<string, ScanGeneration>()

function readDirectory(dirPath: string, signal: AbortSignal): Promise<Dirent[]> {
  return wslGatedReaddir(dirPath, 'scan', signal)
}

function matchesSessionPath(
  agent: SessionIdLookupAgent,
  path: string,
  sessionId: string,
  includeCompressed: boolean
): boolean {
  const { fileMatchesId } = SESSION_FILE_ID_LAYOUTS[agent]
  if (includeCompressed && path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return (
      path.endsWith(`.jsonl${COMPRESSED_ROLLOUT_SUFFIX}`) &&
      fileMatchesId(rolloutTwinPath(path), sessionId)
    )
  }
  return fileMatchesId(path, sessionId)
}

function matchesRequestedSession(scan: ScanGeneration, path: string): boolean {
  for (const sessionId of scan.sessionIdRefCounts.keys()) {
    if (matchesSessionPath(scan.agent, path, sessionId, scan.includeCompressed)) {
      return true
    }
  }
  return false
}

function createScan(
  key: string,
  agent: SessionIdLookupAgent,
  root: string,
  includeCompressed: boolean
): ScanGeneration {
  const scan: ScanGeneration = {
    key,
    agent,
    root,
    includeCompressed,
    controller: new AbortController(),
    sessionIdRefCounts: new Map(),
    waiters: new Set(),
    settled: false
  }
  inFlightScans.set(key, scan)
  return scan
}

function clearScan(scan: ScanGeneration): void {
  if (inFlightScans.get(scan.key) === scan) {
    inFlightScans.delete(scan.key)
  }
}

function removeWaiter(scan: ScanGeneration, waiter: ScanWaiter): boolean {
  if (!scan.waiters.delete(waiter)) {
    return false
  }
  if (waiter.signal && waiter.onAbort) {
    waiter.signal.removeEventListener('abort', waiter.onAbort)
  }
  const count = scan.sessionIdRefCounts.get(waiter.sessionId)
  if (count === 1) {
    scan.sessionIdRefCounts.delete(waiter.sessionId)
  } else if (count) {
    scan.sessionIdRefCounts.set(waiter.sessionId, count - 1)
  }
  return true
}

function settleScan(scan: ScanGeneration, outcome: { paths: string[] } | { error: unknown }): void {
  if (scan.settled) {
    return
  }
  scan.settled = true
  clearScan(scan)
  for (const waiter of scan.waiters) {
    removeWaiter(scan, waiter)
    if ('paths' in outcome) {
      waiter.resolve(outcome.paths)
    } else {
      waiter.reject(outcome.error)
    }
  }
}

function startScan(scan: ScanGeneration): void {
  try {
    const { directoryPredicate } = SESSION_FILE_ID_LAYOUTS[scan.agent]
    const wanted = (id: string): boolean => scan.sessionIdRefCounts.has(id)
    const scanAgent = scan.agent === 'grok-agent-host' ? 'grok' : scan.agent
    const promise = walkSessionFiles(scan.root, scanAgent, [], {
      extensions: new Set(
        scan.includeCompressed ? ['.jsonl', COMPRESSED_ROLLOUT_SUFFIX] : ['.jsonl']
      ),
      filePredicate: (path) => matchesRequestedSession(scan, path),
      directoryPredicate: directoryPredicate
        ? (name, depth) => directoryPredicate(name, depth, wanted)
        : undefined,
      readDirectory: (dirPath) => readDirectory(dirPath, scan.controller.signal),
      signal: scan.controller.signal
    })
    void promise.then(
      (paths) => settleScan(scan, { paths }),
      (error: unknown) => settleScan(scan, { error })
    )
  } catch (error) {
    settleScan(scan, { error })
  }
}

function waitForScan(
  scan: ScanGeneration,
  sessionId: string,
  signal?: AbortSignal
): Promise<string[]> {
  signal?.throwIfAborted()
  return new Promise<string[]>((resolve, reject) => {
    const waiter: ScanWaiter = { sessionId, resolve, reject, signal }
    scan.waiters.add(waiter)
    scan.sessionIdRefCounts.set(sessionId, (scan.sessionIdRefCounts.get(sessionId) ?? 0) + 1)
    if (!signal) {
      return
    }
    waiter.onAbort = () => {
      if (!removeWaiter(scan, waiter)) {
        return
      }
      reject(signal.reason ?? new Error('WSL session scan aborted'))
      if (!scan.settled && scan.waiters.size === 0) {
        scan.settled = true
        clearScan(scan)
        scan.controller.abort()
      }
    }
    signal.addEventListener('abort', waiter.onAbort, { once: true })
    if (signal.aborted) {
      waiter.onAbort()
    }
  })
}

async function scanRoot(
  agent: SessionIdLookupAgent,
  root: string,
  sessionId: string,
  includeCompressed: boolean,
  signal?: AbortSignal
): Promise<{ paths: string[]; joined: boolean }> {
  signal?.throwIfAborted()
  const key = `${agent}\0${includeCompressed ? '1' : '0'}\0${root}`
  const existing = inFlightScans.get(key)
  const scan = existing ?? createScan(key, agent, root, includeCompressed)
  const pending = waitForScan(scan, sessionId, signal)
  if (!existing) {
    startScan(scan)
  }
  return { paths: await pending, joined: Boolean(existing) }
}

async function findSessionPath(
  agent: SessionIdLookupAgent,
  paths: string[],
  sessionId: string,
  includeCompressed: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const matches = paths.filter((path) =>
    matchesSessionPath(agent, path, sessionId, includeCompressed)
  )
  const hit =
    (includeCompressed ? matches.find((path) => !isZstdTranscriptPath(path)) : undefined) ??
    matches[0] ??
    null
  if (!hit || !includeCompressed) {
    return hit
  }
  signal?.throwIfAborted()
  return preferPlainRolloutTwin(hit, (target) => wslGatedStat(target, 'scan', signal))
}

/** Share one walk per WSL root; refresh misses to discover transcripts created after startup. */
export async function findWslSessionPath(
  agent: SessionIdLookupAgent,
  root: string,
  sessionId: string,
  signal?: AbortSignal,
  includeCompressed?: boolean
): Promise<string | null> {
  const compressed = agent === 'codex' && includeCompressed === true
  const first = await scanRoot(agent, root, sessionId, compressed, signal)
  const firstHit = await findSessionPath(agent, first.paths, sessionId, compressed, signal)
  if (firstHit || !first.joined) {
    return firstHit
  }
  const refreshed = await scanRoot(agent, root, sessionId, compressed, signal)
  return findSessionPath(agent, refreshed.paths, sessionId, compressed, signal)
}
