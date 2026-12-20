import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { buildAiVaultResumeCommand } from '../../../../shared/ai-vault/resume/ai-vault-resume-command'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  foldDarwinPrivateTmp,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForLocalPlatform
} from '../../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readCodexStateDbIndexedThreadsOffMain } from '../../../codex/history/index/codex-state-db-off-main'
import type { CodexThreadMetadata } from '../../../codex/history/index/codex-thread-metadata'
import { parseCodexRolloutThreadId } from '../../../codex/history/rollouts/codex-rollout-thread-id'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { SCOPE_LOOKUP_BATCH } from '../../scope/session-scanner-scope-cwd-check'
import {
  physicalSessionCandidates,
  type SessionFileCandidate,
  type SessionFileChoice
} from '../../session-scanner-types'
import { codexRolloutAliasName } from './codex-session-root-dedup'
import { codexHomeFromSessionFilePath } from './session-scanner-codex-title-index'

type ThreadBatch = {
  ids: Set<string>
  read?: Promise<Map<string, CodexThreadMetadata>>
}

function homeFor(candidate: SessionFileCandidate): string | null {
  return candidate.codexHome ?? codexHomeFromSessionFilePath(candidate.file.path)
}

function groupByHome(
  choices: readonly SessionFileChoice[],
  start: number
): Map<string, ThreadBatch> {
  const groups = new Map<string, ThreadBatch>()
  for (const choice of choices.slice(start, start + SCOPE_LOOKUP_BATCH)) {
    for (const candidate of physicalSessionCandidates(choice)) {
      if (candidate.agent !== 'codex') {
        continue
      }
      const id = parseCodexRolloutThreadId(candidate.file.path)?.threadId
      const home = homeFor(candidate)
      if (!id || !home) {
        continue
      }
      const group = groups.get(home) ?? { ids: new Set<string>() }
      group.ids.add(id)
      groups.set(home, group)
    }
  }
  return groups
}

function matchesRollout(
  thread: CodexThreadMetadata,
  path: string,
  platform: NodeJS.Platform
): boolean {
  const wsl = platform === 'win32' ? parseWslUncPath(path) : null
  const host = wsl ? 'linux' : platform
  const normalize = (file: string): string =>
    foldDarwinPrivateTmp(
      normalizeRuntimePathForLocalPlatform(codexRolloutAliasName(file), host),
      host
    )
  if (!thread.cwd.trim() || thread.cwd.includes('\0')) {
    return false
  }
  if (host === 'win32' ? !isWindowsAbsolutePathLike(thread.cwd) : !thread.cwd.startsWith('/')) {
    return false
  }
  return normalize(wsl?.linuxPath ?? path) === normalize(thread.rolloutPath)
}

/** Share one bounded worker query per Codex home across the parser workers. */
export function createCodexThreadLookup(platform: NodeJS.Platform, signal?: AbortSignal) {
  let batch: SessionFileChoice | undefined
  let groups = new Map<string, ThreadBatch>()
  const unavailable = new Set<string>()
  async function read(home: string, ids: Set<string>): Promise<Map<string, CodexThreadMetadata>> {
    const result = await withTimeout(
      readCodexStateDbIndexedThreadsOffMain(home, [...ids], { includeMetadata: true }),
      500,
      null
    )
    if (result?.kind !== 'ok' || !result.metadata) {
      unavailable.add(home)
      return new Map()
    }
    return new Map(result.metadata.map((row) => [row.id.toLowerCase(), row]))
  }
  return async (
    candidate: SessionFileCandidate,
    choices: readonly SessionFileChoice[],
    index: number
  ): Promise<CodexThreadMetadata | undefined> => {
    const home = homeFor(candidate)
    if (!home || unavailable.has(home)) {
      return
    }
    const path = candidate.file.path
    const id = parseCodexRolloutThreadId(path)?.threadId
    if (!id) {
      return
    }
    const start = Math.floor(index / SCOPE_LOOKUP_BATCH) * SCOPE_LOOKUP_BATCH
    if (choices[start] !== batch) {
      batch = choices[start]
      groups = groupByHome(choices, start)
    }
    const group = groups.get(home)
    if (!group) {
      return
    }
    group.read ??= read(home, group.ids)
    const row = (await waitForAiVaultScan(group.read, signal)).get(id)
    return row && matchesRollout(row, path, platform) ? row : undefined
  }
}

export type CodexThreadLookup = ReturnType<typeof createCodexThreadLookup>

export function mergeCodexThreadMetadata(
  session: AiVaultSession,
  thread: CodexThreadMetadata,
  platform: NodeJS.Platform
): AiVaultSession {
  if (
    session.agent !== 'codex' ||
    session.sessionId.toLowerCase() !== thread.id.toLowerCase() ||
    thread.updatedAtMs <= 0 ||
    thread.updatedAtMs < Date.parse(session.updatedAt ?? session.createdAt ?? '')
  ) {
    return session
  }
  const title =
    session.titleKind === 'named' || !thread.title ? null : normalizeTitleText(thread.title)
  const cwd = thread.cwd
  const named = title ? { ...session, title, titleKind: 'named' as const } : session
  if (cwd === session.cwd) {
    return named
  }
  return {
    ...named,
    cwd,
    branch: null,
    resumeCommand: buildAiVaultResumeCommand({
      agent: 'codex',
      sessionId: session.sessionId,
      cwd,
      platform,
      codexHome: session.codexHome,
      resumeFilePath: session.filePath
    })
  }
}
