import type { Stats } from 'node:fs'
import { join } from 'node:path'
import type {
  AiVaultSessionTitle,
  AiVaultSessionTitleRequest
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { createTimedMemo, TIMED_MEMO_STAT_CONCURRENCY } from '#shared/concurrency/timed-memo'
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
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  antigravityMetadataCachePathFromTranscriptPath,
  antigravitySummariesDbPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { codexHomeFromSessionFilePath } from '../scanners/codex/session-scanner-codex-title-index'
import { lruSet, statAntigravitySummaryDb } from './session-title-antigravity-summary-titles'
import type { AiVaultSessionTitleReadResult } from './session-title-file-reader'

const MAX_ANSWERS = 512
const RECENT_CHANGE_MS = 60_000
const STAT_TIMED_OUT = Symbol('stat-timed-out')
const MISSING: StatPart = { signature: 'missing', mtimeMs: null }
const UNREADABLE: StatPart = { signature: 'unreadable', mtimeMs: null }
const EMPTY_ANSWER: CachedAnswer = { title: null, hostPath: null, signature: '', settled: false }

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
let statSemaphore = new PrioritySemaphore(TIMED_MEMO_STAT_CONCURRENCY)
let timedStat = createTimedMemo<Stats | { error: unknown }>()

async function boundedStat(p: string, useLstat: boolean, signal?: AbortSignal): Promise<Stats> {
  const res = await timedStat(`${useLstat ? 'lstat' : 'stat'}:${p}`, signal, async (limit) => {
    const release = await statSemaphore.acquire(0, limit)
    const raw = (useLstat ? wslGatedLstat : wslGatedStat)(p, 'scan', limit).catch((e) => ({
      error: e
    }))
    void raw.finally(release)
    return raw
  }).catch(() => {
    throwIfAiVaultScanCancelled(signal)
    throw STAT_TIMED_OUT
  })
  if ('error' in res) {
    throw res.error
  }
  return res
}

function onStatError(error: unknown, signal?: AbortSignal): StatPart {
  throwIfAiVaultScanCancelled(signal)
  if (error === STAT_TIMED_OUT) {
    throw error
  }
  return isDefinitiveAbsence(error) ? MISSING : UNREADABLE
}

const statFile = (p: string, useLstat: boolean, signal?: AbortSignal): Promise<StatPart> =>
  boundedStat(p, useLstat, signal).then(
    (s) =>
      s.isFile()
        ? { signature: `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`, mtimeMs: s.mtimeMs }
        : { signature: 'not-file', mtimeMs: null },
    (e) => onStatError(e, signal)
  )

const statDb = (db: string, signal?: AbortSignal): Promise<StatPart> =>
  statAntigravitySummaryDb(db, signal, (p, s) => boundedStat(p, false, s)).then(
    (r) => r ?? MISSING,
    (e) => onStatError(e, signal)
  )

export function clearAiVaultSessionTitleAnswers(resetStalls = false): void {
  generation++
  answers.clear()
  if (resetStalls) {
    statSemaphore = new PrioritySemaphore(TIMED_MEMO_STAT_CONCURRENCY)
    timedStat = createTimedMemo<Stats | { error: unknown }>()
  }
}

export async function checkAiVaultSessionTitleAnswers(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<{ generation: number; items: CheckedTitleRequest[] }> {
  throwIfAiVaultScanCancelled(signal)
  const snapshotGeneration = generation
  const now = Date.now()
  const statCache = new Map<string, Promise<StatPart>>()
  const shared = (k: string, load: () => Promise<StatPart>) =>
    statCache.get(k) ?? statCache.set(k, load()).get(k)!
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
        const lstat = (p: string) => shared(`l:${p}`, () => statFile(p, true, signal))
        const norm = normalizeWindowsTranscriptPath(rawPath)
        const isWsl = needsWslHostTranslation(norm)
        hostPath = priorHost ?? (isWsl ? await resolveWsl(norm) : norm || null)
        let filePart = hostPath ? await lstat(hostPath) : null
        // Re-resolve a remembered WSL path when its file disappears (e.g. retargeted symlink).
        if (filePart?.signature === 'missing' && priorHost && isWsl) {
          hostPath = await resolveWsl(norm)
          filePart = hostPath ? await lstat(hostPath) : null
        }
        if (!hostPath || !filePart) {
          signature = 'unreadable'
        } else {
          const parts: StatPart[] = []
          if (request.agent === 'antigravity') {
            const db = antigravitySummariesDbPathFromTranscriptPath(hostPath)
            const meta = antigravityMetadataCachePathFromTranscriptPath(hostPath)
            if (db) {
              parts.push(await shared(`db:${db}`, () => statDb(db, signal)))
            }
            if (meta) {
              parts.push(await shared(`s:${meta}`, () => statFile(meta, false, signal)))
            }
          } else if (request.agent === 'codex') {
            const home = codexHomeFromSessionFilePath(hostPath)
            if (home) {
              parts.push(
                await shared(`s:${home}`, () =>
                  statFile(join(home, 'session_index.jsonl'), false, signal)
                )
              )
            }
          }
          parts.push(filePart)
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
      return { ...EMPTY_ANSWER, ...answers.get(key), key, request, settled: false, hit: true }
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

  return { generation: snapshotGeneration, items: await Promise.all(requests.map(checkOne)) }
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
