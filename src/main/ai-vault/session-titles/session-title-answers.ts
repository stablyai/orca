import type { Stats } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  AiVaultSessionTitle,
  AiVaultSessionTitleRequest
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { normalizeWindowsTranscriptPath } from '#shared/file-access/wsl-paths'
import {
  needsWslHostTranslation,
  toHostReadableTranscriptPath
} from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import {
  wslGatedLstat,
  wslGatedStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { wslTranscriptFsRefusal } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  antigravityMetadataCachePathFromTranscriptPath,
  antigravitySummariesDbPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { codexHomeFromSessionFilePath } from '../scanners/codex/session-scanner-codex-title-index'
import { lruSet, statAntigravitySummaryDb } from './session-title-antigravity-summary-titles'
import type { AiVaultSessionTitleReadResult } from './session-title-file-reader'

const MAX_ANSWERS = 512
const RECENT_CHANGE_MS = 60_000
const STAT_CONCURRENCY = 2
const STAT_TIMED_OUT = Symbol('stat-timed-out')
type StatPart = { signature: string; mtimeMs: number | null }
type CachedAnswer = {
  title: AiVaultSessionTitle | null
  hostPath: string | null
  signature: string
  settled: boolean
}
type CheckedTitleRequest = CachedAnswer & {
  key: string
  request: AiVaultSessionTitleRequest
  hit: boolean
}

const answers = new Map<string, CachedAnswer>()
let generation = 0
const slots = new PrioritySemaphore(STAT_CONCURRENCY)
const queues = new Map<string, Promise<void>>()
const stalled = new Set<string>()
const retryAfter = new Map<string, number>()
let allStalled = new AbortController()

function boundedStat(
  home: string,
  path: string,
  lstat: boolean,
  signal?: AbortSignal
): Promise<Stats> {
  return runKeyedSerializedOperation(queues, home, async () => {
    throwIfAiVaultScanCancelled(signal)
    if (stalled.has(home) || Date.now() < (retryAfter.get(home) ?? 0)) {
      throw STAT_TIMED_OUT
    }
    const release = await slots.acquire(
      0,
      signal ? AbortSignal.any([signal, allStalled.signal]) : allStalled.signal
    )
    // Only the filesystem can free the worker. A timeout ends this pass's wait.
    const raw = (lstat ? wslGatedLstat : wslGatedStat)(path, 'scan').finally(() => {
      if (stalled.delete(home) && allStalled.signal.aborted) {
        allStalled = new AbortController()
      }
      release()
    })
    const limit = AbortSignal.timeout(2_000)
    try {
      return await waitForPromiseWithSignal(raw, limit)
    } catch (error) {
      if (error !== limit.reason || !limit.aborted) {
        throw error
      }
      stalled.add(home)
      lruSet(retryAfter, home, Date.now() + 60_000, MAX_ANSWERS)
      if (stalled.size === STAT_CONCURRENCY) {
        allStalled.abort(STAT_TIMED_OUT)
      }
      throw STAT_TIMED_OUT
    }
  })
}

export function clearAiVaultSessionTitleAnswers(): void {
  generation++
  answers.clear()
}

export async function checkAiVaultSessionTitleAnswers(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<{ generation: number; items: CheckedTitleRequest[] }> {
  throwIfAiVaultScanCancelled(signal)
  const snapshotGeneration = generation
  const now = Date.now()
  const statCache = new Map<string, Promise<StatPart>>()
  const stat = (home: string, path: string, kind: 'db' | 'stat' | 'lstat') => {
    const key = `${kind}:${path}`
    const load = async (): Promise<StatPart> => {
      try {
        const read = (p: string) => boundedStat(home, p, kind === 'lstat', signal)
        if (kind === 'db') {
          const db = await statAntigravitySummaryDb(path, signal, read)
          return db ?? { signature: 'missing', mtimeMs: null }
        }
        const s = await read(path)
        if (!s.isFile()) {
          return { signature: 'not-file', mtimeMs: null }
        }
        const signature = `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`
        return { signature, mtimeMs: s.mtimeMs }
      } catch (error) {
        throwIfAiVaultScanCancelled(signal)
        if (error === STAT_TIMED_OUT) {
          throw error
        }
        return { signature: isDefinitiveAbsence(error) ? 'missing' : 'unreadable', mtimeMs: null }
      }
    }
    return statCache.get(key) ?? statCache.set(key, load()).get(key)!
  }
  const resolveWsl = (p: string) =>
    toHostReadableTranscriptPath(p, { signal }).catch((e: unknown) => {
      throwIfAiVaultScanCancelled(signal)
      void wslTranscriptFsRefusal(e)
      return null
    })

  const checkOne = async (request: AiVaultSessionTitleRequest): Promise<CheckedTitleRequest> => {
    const rawPath = request.transcriptPath?.trim() ?? ''
    const key = `${request.agent}\0${request.sessionId}\0${rawPath}`
    const priorHost = answers.get(key)?.hostPath ?? null
    let hostPath: string | null = null
    let signature = 'no-path'
    let settled = true
    try {
      if (rawPath) {
        const isAntigravity = request.agent === 'antigravity'
        const inspect = async (path: string) => {
          const codex = request.agent === 'codex' ? codexHomeFromSessionFilePath(path) : null
          const db = isAntigravity ? antigravitySummariesDbPathFromTranscriptPath(path) : null
          const home = codex ?? dirname(db ?? path)
          return { home, codex, db, file: await stat(home, path, 'lstat') }
        }
        const norm = normalizeWindowsTranscriptPath(rawPath)
        const isWsl = needsWslHostTranslation(norm)
        hostPath = priorHost ?? (isWsl ? await resolveWsl(norm) : norm || null)
        let filePart = hostPath ? await inspect(hostPath) : null
        // Re-resolve a remembered WSL path when its file disappears (e.g. retargeted symlink).
        if (filePart?.file.signature === 'missing' && priorHost && isWsl) {
          hostPath = await resolveWsl(norm)
          filePart = hostPath ? await inspect(hostPath) : null
        }
        if (!hostPath || !filePart) {
          signature = 'unreadable'
        } else {
          const { home, codex, db, file } = filePart
          const parts = [file]
          if (codex) {
            parts.push(await stat(home, join(codex, 'session_index.jsonl'), 'stat'))
          }
          if (db) {
            parts.push(await stat(home, db, 'db'))
          }
          const meta = isAntigravity && antigravityMetadataCachePathFromTranscriptPath(hostPath)
          if (meta) {
            parts.push(await stat(home, meta, 'stat'))
          }
          signature = parts.map((p) => p.signature).join('|')
          settled = !parts.some(
            (p) => p.mtimeMs !== null && Math.abs(now - p.mtimeMs) < RECENT_CHANGE_MS
          )
        }
      }
    } catch (error) {
      throwIfAiVaultScanCancelled(signal)
      if (error !== STAT_TIMED_OUT) {
        throw error
      }
      const title = answers.get(key)?.title ?? null
      return { key, request, title, hostPath, signature, settled: false, hit: true }
    }
    throwIfAiVaultScanCancelled(signal)
    const cached = answers.get(key)
    const hit =
      settled &&
      cached?.settled === true &&
      cached.hostPath === hostPath &&
      cached.signature === signature
    if (hit) {
      lruSet(answers, key, cached, MAX_ANSWERS)
    }
    return { key, request, hostPath, signature, settled, hit, title: hit ? cached.title : null }
  }

  const items = await waitForAiVaultScan(Promise.all(requests.map(checkOne)), signal)
  return { generation: snapshotGeneration, items }
}

export function storeAiVaultSessionTitleAnswers(
  snapshotGeneration: number,
  misses: readonly CheckedTitleRequest[],
  fetched: AiVaultSessionTitleReadResult
): void {
  const byId = new Map(fetched.titles.map((t) => [`${t.agent}\0${t.sessionId}`, t]))
  const unsettled = new Set(fetched.unsettled)
  for (const item of misses) {
    const id = `${item.request.agent}\0${item.request.sessionId}`
    item.title = byId.get(id) ?? null
    if (snapshotGeneration === generation) {
      const { title, hostPath, signature } = item
      lruSet(
        answers,
        item.key,
        { title, hostPath, signature, settled: item.settled && !unsettled.has(id) },
        MAX_ANSWERS
      )
    }
  }
}
