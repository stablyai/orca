import { join } from 'node:path'
import type {
  AiVaultSessionTitle,
  AiVaultSessionTitleRequest
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import { normalizeWindowsTranscriptPath } from '#shared/file-access/wsl-paths'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  needsWslHostTranslation,
  toHostReadableTranscriptPath
} from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import { wslTranscriptFsRefusal } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import {
  wslGatedLstat,
  wslGatedStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { codexHomeFromSessionFilePath } from '../scanners/codex/session-scanner-codex-title-index'
import {
  antigravityMetadataCachePathFromTranscriptPath,
  antigravitySummariesDbPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { statAntigravitySummaryDb } from './session-title-antigravity-summary-titles'

const MAX_ANSWERS = 512
const RECENT_CHANGE_MS = 60_000

type StatPart = { signature: string; mtimeMs: number | null }

type CachedAnswer = {
  title: AiVaultSessionTitle | null
  hostPath: string | null
  signature: string
  settled: boolean
  seq: number
}

type CheckedTitleRequest = {
  key: string
  request: AiVaultSessionTitleRequest
  hostPath: string | null
  signature: string
  settled: boolean
  hit: boolean
  cachedTitle: AiVaultSessionTitle | null
}

const answers = new Map<string, CachedAnswer>()
let generation = 0
let sequence = 0

function answerKey(request: AiVaultSessionTitleRequest): string {
  return `${request.agent}\0${request.sessionId}\0${request.transcriptPath?.trim() ?? ''}`
}

function lruSet(key: string, value: CachedAnswer): void {
  answers.delete(key)
  answers.set(key, value)
  if (answers.size > MAX_ANSWERS) {
    const oldest = answers.keys().next()
    if (!oldest.done) {
      answers.delete(oldest.value)
    }
  }
}

function isRecent(mtimeMs: number | null, now: number): boolean {
  return mtimeMs !== null && Math.abs(now - mtimeMs) < RECENT_CHANGE_MS
}

async function statOne(
  filePath: string,
  useLstat: boolean,
  signal: AbortSignal | undefined
): Promise<StatPart> {
  try {
    const s = useLstat
      ? await wslGatedLstat(filePath, 'scan', signal)
      : await wslGatedStat(filePath, 'scan', signal)
    throwIfAiVaultScanCancelled(signal)
    if (!s.isFile()) {
      return { signature: 'not-file', mtimeMs: null }
    }
    return {
      signature: `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`,
      mtimeMs: s.mtimeMs
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
    return {
      signature: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable',
      mtimeMs: null
    }
  }
}

export function clearAiVaultSessionTitleAnswers(): void {
  generation++
  answers.clear()
}

export async function checkAiVaultSessionTitleAnswers(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<{ generation: number; seq: number; items: CheckedTitleRequest[] }> {
  throwIfAiVaultScanCancelled(signal)
  const snapshotGeneration = generation
  const seq = ++sequence
  const now = Date.now()
  const statCache = new Map<string, Promise<StatPart>>()
  const hostPathCache = new Map<string, Promise<string | null>>()

  const sharedStat = (cacheKey: string, load: () => Promise<StatPart>): Promise<StatPart> => {
    let pending = statCache.get(cacheKey)
    if (!pending) {
      pending = load()
      statCache.set(cacheKey, pending)
    }
    return pending
  }

  const resolveHostPath = (
    rawPath: string,
    cachedHostPath: string | null
  ): Promise<string | null> => {
    if (cachedHostPath) {
      return Promise.resolve(cachedHostPath)
    }
    const normalized = normalizeWindowsTranscriptPath(rawPath)
    if (!needsWslHostTranslation(normalized)) {
      return Promise.resolve(normalized || null)
    }
    let pending = hostPathCache.get(normalized)
    if (!pending) {
      pending = toHostReadableTranscriptPath(normalized, { signal }).catch((error: unknown) => {
        throwIfAiVaultScanCancelled(signal)
        void wslTranscriptFsRefusal(error)
        return null
      })
      hostPathCache.set(normalized, pending)
    }
    return pending
  }

  const items = await Promise.all(
    requests.map(async (request): Promise<CheckedTitleRequest> => {
      const key = answerKey(request)
      const cached = answers.get(key)
      const rawPath = request.transcriptPath?.trim()
      if (!rawPath) {
        const hit =
          snapshotGeneration === generation &&
          cached !== undefined &&
          cached.signature === 'no-path'
        if (hit) {
          lruSet(key, cached)
        }
        return {
          key,
          request,
          hostPath: null,
          signature: 'no-path',
          settled: true,
          hit,
          cachedTitle: hit ? cached.title : null
        }
      }

      const hostPath = await resolveHostPath(rawPath, cached?.hostPath ?? null)
      throwIfAiVaultScanCancelled(signal)
      if (!hostPath) {
        const hit =
          snapshotGeneration === generation &&
          cached !== undefined &&
          cached.signature === 'unreadable'
        if (hit) {
          lruSet(key, cached)
        }
        return {
          key,
          request,
          hostPath: null,
          signature: 'unreadable',
          settled: true,
          hit,
          cachedTitle: hit ? cached.title : null
        }
      }

      const partPromises: Promise<StatPart>[] = []
      if (request.agent === 'codex') {
        const home = codexHomeFromSessionFilePath(hostPath)
        if (home) {
          const indexPath = join(home, 'session_index.jsonl')
          partPromises.push(
            sharedStat(`stat:${indexPath}`, () => statOne(indexPath, false, signal))
          )
        }
      } else if (request.agent === 'antigravity') {
        const dbPath = antigravitySummariesDbPathFromTranscriptPath(hostPath)
        if (dbPath) {
          partPromises.push(
            sharedStat(`agdb:${dbPath}`, async () => {
              const db = await statAntigravitySummaryDb(dbPath, signal)
              throwIfAiVaultScanCancelled(signal)
              return db
                ? { signature: db.signature, mtimeMs: db.mtimeMs }
                : { signature: 'unreadable', mtimeMs: null }
            })
          )
        }
        const metadataPath = antigravityMetadataCachePathFromTranscriptPath(hostPath)
        if (metadataPath) {
          partPromises.push(
            sharedStat(`stat:${metadataPath}`, () => statOne(metadataPath, false, signal))
          )
        }
      }
      partPromises.push(sharedStat(`lstat:${hostPath}`, () => statOne(hostPath, true, signal)))

      const parts = await Promise.all(partPromises)
      throwIfAiVaultScanCancelled(signal)
      const signature = parts.map((part) => part.signature).join('|')
      const recent = parts.some((part) => isRecent(part.mtimeMs, now))
      const hit =
        snapshotGeneration === generation &&
        !recent &&
        cached !== undefined &&
        cached.settled &&
        cached.signature === signature
      if (hit) {
        lruSet(key, cached)
      }
      return {
        key,
        request,
        hostPath,
        signature,
        settled: !recent,
        hit,
        cachedTitle: hit ? cached.title : null
      }
    })
  )

  return { generation: snapshotGeneration, seq, items }
}

export function storeAiVaultSessionTitleAnswers(
  snapshotGeneration: number,
  seq: number,
  misses: readonly CheckedTitleRequest[],
  titles: readonly AiVaultSessionTitle[]
): void {
  if (snapshotGeneration !== generation) {
    return
  }
  const byIdentity = new Map(titles.map((title) => [`${title.agent}\0${title.sessionId}`, title]))
  for (const item of misses) {
    const existing = answers.get(item.key)
    if (existing && existing.seq > seq) {
      continue
    }
    const title = byIdentity.get(`${item.request.agent}\0${item.request.sessionId}`) ?? null
    lruSet(item.key, {
      title,
      hostPath: item.hostPath,
      signature: item.signature,
      settled: item.settled,
      seq
    })
  }
}
