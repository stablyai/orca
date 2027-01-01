import type {
  AiVaultListResult,
  AiVaultSubagentListResult,
  AiVaultFirstUserPromptResult as ReadAiVaultFirstUserPromptResult
} from '#shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultSessionTitleRequest,
  AiVaultSessionTitlesResult
} from '#shared/ai-vault/contracts/ai-vault-session-title'
import type { ReadAiVaultFirstUserPromptArgs } from '../prompts/session-first-user-prompt-read'

import {
  clearAiVaultServiceRestartCircuit,
  invalidateAiVaultServiceCache,
  listAiVaultSubagentSessionsInService,
  readAiVaultFirstUserPromptInService,
  resetAiVaultScannerServiceForTests,
  resolveAiVaultSessionTitlesInService,
  scanAiVaultSessionsInService
} from './session-scanner-service-spawn'
import type {
  AiVaultServiceScanOptions,
  AiVaultServiceSubagentRequest
} from './session-scanner-service-protocol'
import { join } from 'node:path'
import { ANTIGRAVITY_HISTORY_ROOTS } from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { isWslUncPath, parseWslUncPath } from '#shared/file-access/wsl-paths'
import { needsWslHostResolution } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import type { OpenCodeWslRuntime } from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { LocalAiVaultScanProgressHandle } from '../scan-lifecycle/ai-vault-local-scan-progress'
import {
  checkAiVaultSessionTitleAnswers,
  clearAiVaultSessionTitleAnswers,
  storeAiVaultSessionTitleAnswers
} from '../session-titles/session-title-answers'

const WSL_TITLE_HOMES_TTL_MS = 60_000
const WSL_TITLE_READERS_TIMEOUT_MS = 2_000
let cachedWslTitleHomes: { homes: string[]; distros: Set<string>; expiresAt: number } | null = null

function raceWslPrep<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) {
    work.catch(() => undefined)
    return Promise.resolve(undefined)
  }
  return new Promise((resolve) => {
    const finish = (value: T | undefined): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = (): void => finish(undefined)
    const timer = setTimeout(() => finish(undefined), WSL_TITLE_READERS_TIMEOUT_MS)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    work.then(finish, () => finish(undefined))
  })
}

// Let forced refreshes retry after a local service circuit opens.
export function clearAiVaultBackgroundRestartCircuit(): void {
  clearAiVaultServiceRestartCircuit()
}

export function scanAiVaultSessionsInBackground(
  options: AiVaultServiceScanOptions,
  signal?: AbortSignal,
  progress?: LocalAiVaultScanProgressHandle
): Promise<AiVaultListResult> {
  return scanAiVaultSessionsInService(options, signal, progress).finally(
    clearAiVaultSessionTitleAnswers
  )
}

async function wslAntigravityTitleReaders(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<readonly OpenCodeWslRuntime[] | undefined> {
  try {
    const distroOf = (p: string): string | undefined => parseWslUncPath(p)?.distro.toLowerCase()
    const wslPaths = requests.flatMap((r) =>
      r.agent === 'antigravity' && r.transcriptPath && needsWslHostResolution(r.transcriptPath)
        ? [r.transcriptPath]
        : []
    )
    const cacheHit =
      cachedWslTitleHomes &&
      Date.now() < cachedWslTitleHomes.expiresAt &&
      wslPaths.every((p) => {
        const d = distroOf(p)
        return Boolean(d && cachedWslTitleHomes!.distros.has(d))
      })
    let homes = cacheHit ? cachedWslTitleHomes!.homes : null
    if (!homes) {
      const { readRunningWslHomeDirsUnlessStopped } =
        await import('../../wsl/discovery/wsl-home-unless-stopped')
      const probe = await readRunningWslHomeDirsUnlessStopped()
      if (!probe.confirmed || probe.homes.length === 0) {
        return undefined
      }
      homes = probe.homes
      const distros = new Set(homes.map(distroOf).filter((d): d is string => Boolean(d)))
      cachedWslTitleHomes = { homes, distros, expiresAt: Date.now() + WSL_TITLE_HOMES_TTL_MS }
      if (signal?.aborted) {
        return undefined
      }
    }
    const { prepareOpenCodeWslReaders } =
      await import('../scanners/opencode/reader-transport/opencode-wsl-runtime-preparation')
    const dbs = homes.flatMap((h) =>
      ANTIGRAVITY_HISTORY_ROOTS.map((o) => join(h, '.gemini', o, 'conversation_summaries.db'))
    )
    const readers = await prepareOpenCodeWslReaders(homes, dbs)
    return readers.length > 0 && !signal?.aborted ? readers : undefined
  } catch {
    return undefined
  }
}

export async function resolveAiVaultSessionTitlesInBackground(
  requests: AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<AiVaultSessionTitlesResult> {
  throwIfAiVaultScanCancelled(signal)
  if (requests.length === 0) {
    return { titles: [] }
  }
  const checked = await checkAiVaultSessionTitleAnswers(requests, signal)
  const misses = checked.items.filter((item) => !item.hit)
  if (misses.length === 0) {
    return {
      titles: checked.items.flatMap((item) => (item.cachedTitle ? [item.cachedTitle] : []))
    }
  }
  const missedRequests = misses.map((item) => item.request)
  const needsWsl =
    process.platform === 'win32' &&
    !signal?.aborted &&
    missedRequests.some(
      (r) =>
        r.agent === 'antigravity' &&
        Boolean(r.transcriptPath && needsWslHostResolution(r.transcriptPath))
    )
  const readers = needsWsl
    ? await raceWslPrep(wslAntigravityTitleReaders(missedRequests, signal), signal)
    : undefined
  const fetched = await resolveAiVaultSessionTitlesInService(missedRequests, signal, readers)
  if (!signal?.aborted) {
    storeAiVaultSessionTitleAnswers(checked.generation, checked.seq, misses, fetched.titles)
  }
  const fetchedById = new Map(fetched.titles.map((t) => [`${t.agent}\0${t.sessionId}`, t]))
  return {
    titles: checked.items.flatMap((item) => {
      const title = item.hit
        ? item.cachedTitle
        : (fetchedById.get(`${item.request.agent}\0${item.request.sessionId}`) ?? null)
      return title ? [title] : []
    })
  }
}

export function listAiVaultSubagentSessionsInBackground(
  request: AiVaultServiceSubagentRequest
): Promise<AiVaultSubagentListResult> {
  return listAiVaultSubagentSessionsInService(request)
}

export async function readAiVaultFirstUserPromptInBackground(
  request: ReadAiVaultFirstUserPromptArgs
): Promise<ReadAiVaultFirstUserPromptResult> {
  // Codex and Claude first prompts don't use the WSL SQLite readers.
  if (
    process.platform === 'win32' &&
    request.agent !== 'codex' &&
    request.agent !== 'claude' &&
    isWslUncPath(request.filePath)
  ) {
    const { localAiVaultScanRoots } = await import('../discovery/ai-vault-scan-roots')
    const roots = await localAiVaultScanRoots()
    request = { ...request, wslOpenCodeReaders: roots.wslOpenCodeReaders ?? [] }
  }
  return readAiVaultFirstUserPromptInService(request)
}

export function invalidateAiVaultBackgroundCache(paths: string[]): Promise<void> {
  clearAiVaultSessionTitleAnswers()
  return invalidateAiVaultServiceCache(paths)
}

export function resetAiVaultScannerBackgroundForTests(): void {
  cachedWslTitleHomes = null
  clearAiVaultSessionTitleAnswers()
  resetAiVaultScannerServiceForTests()
}
