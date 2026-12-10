import type {
  AiVaultListResult,
  AiVaultSubagentListResult,
  AiVaultFirstUserPromptResult as ReadAiVaultFirstUserPromptResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  AiVaultSessionTitleRequest,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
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
import { ANTIGRAVITY_HISTORY_ROOTS } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { isWslUncPath, parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { needsWslHostResolution } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import type { OpenCodeWslRuntime } from '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import type { LocalAiVaultScanProgressHandle } from '../scan-lifecycle/ai-vault-local-scan-progress'

const WSL_TITLE_HOMES_TTL_MS = 60_000
let cachedWslTitleHomes: { homes: string[]; distros: Set<string>; expiresAt: number } | null = null

// Let forced refreshes retry after a local service circuit opens.
export function clearAiVaultBackgroundRestartCircuit(): void {
  clearAiVaultServiceRestartCircuit()
}

export function scanAiVaultSessionsInBackground(
  options: AiVaultServiceScanOptions,
  signal?: AbortSignal,
  progress?: LocalAiVaultScanProgressHandle
): Promise<AiVaultListResult> {
  return scanAiVaultSessionsInService(options, signal, progress)
}

async function wslAntigravityTitleReaders(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): Promise<readonly OpenCodeWslRuntime[] | undefined> {
  try {
    const distroOf = (p: string): string | undefined => parseWslUncPath(p)?.distro.toLowerCase()
    const needed = requests.flatMap((r) => {
      const d =
        r.agent === 'antigravity' && r.transcriptPath ? distroOf(r.transcriptPath) : undefined
      return d ? [d] : []
    })
    let homes =
      cachedWslTitleHomes &&
      Date.now() < cachedWslTitleHomes.expiresAt &&
      needed.every((d) => cachedWslTitleHomes!.distros.has(d))
        ? cachedWslTitleHomes.homes
        : null
    if (!homes) {
      const { readRunningWslHomeDirsUnlessStopped } =
        await import('../../wsl/discovery/wsl-home-unless-stopped')
      const probe = await readRunningWslHomeDirsUnlessStopped()
      if (!probe.confirmed || probe.homes.length === 0 || signal?.aborted) {
        return undefined
      }
      homes = probe.homes
      const distros = new Set(homes.flatMap((h) => (distroOf(h) ? [distroOf(h)!] : [])))
      cachedWslTitleHomes = { homes, distros, expiresAt: Date.now() + WSL_TITLE_HOMES_TTL_MS }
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
  const needsWslReaders =
    process.platform === 'win32' &&
    !signal?.aborted &&
    requests.some(
      (request) =>
        request.agent === 'antigravity' &&
        Boolean(request.transcriptPath && needsWslHostResolution(request.transcriptPath))
    )
  const wslOpenCodeReaders = needsWslReaders
    ? await wslAntigravityTitleReaders(requests, signal)
    : undefined
  return resolveAiVaultSessionTitlesInService(requests, signal, wslOpenCodeReaders)
}

export function listAiVaultSubagentSessionsInBackground(
  request: AiVaultServiceSubagentRequest
): Promise<AiVaultSubagentListResult> {
  return listAiVaultSubagentSessionsInService(request)
}

export async function readAiVaultFirstUserPromptInBackground(
  request: ReadAiVaultFirstUserPromptArgs
): Promise<ReadAiVaultFirstUserPromptResult> {
  if (process.platform === 'win32' && isWslUncPath(request.filePath)) {
    const { localAiVaultScanRoots } = await import('../discovery/ai-vault-scan-roots')
    const roots = await localAiVaultScanRoots()
    request = { ...request, wslOpenCodeReaders: roots.wslOpenCodeReaders ?? [] }
  }
  return readAiVaultFirstUserPromptInService(request)
}

export function invalidateAiVaultBackgroundCache(paths: string[]): Promise<void> {
  return invalidateAiVaultServiceCache(paths)
}

export function resetAiVaultScannerBackgroundForTests(): void {
  cachedWslTitleHomes = null
  resetAiVaultScannerServiceForTests()
}
