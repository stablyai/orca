import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { sessionFileExecutionNamespace } from '../../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'

import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { sessionSortTime } from '../../parsing/session-scanner-accumulator'
import { isArchivedCodexRolloutPath } from '../../../codex/history/resume/codex-rollout-layout'
import { CODEX_ROLLOUT_FILE_NAME_PATTERN } from '../../../codex/history/rollouts/codex-rollout-compressed-twin'

// Bridging and backfill expose one rollout through multiple roots; list only its canonical alias (#7521).

// Legacy names require content proof; canonical names encode immutable rollout identity.

// Hosts can scan foreign-platform paths, so handle both separators independently of node:path.
export function lastPathSegment(filePath: string): string {
  const sep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return sep === -1 ? filePath : filePath.slice(sep + 1)
}

// Codex archives idle rollouts as .jsonl.zst and restores the .jsonl on resume, so both names alias one rollout.
export function codexRolloutAliasName(fileName: string): string {
  return fileName.endsWith('.zst') ? fileName.slice(0, -'.zst'.length) : fileName
}

/** Returns null when both or neither alias is archived; otherwise whether `filePath` is the live one. */
function codexLiveAliasBeats(filePath: string, bestPath: string): boolean | null {
  const archived = filePath.endsWith('.zst')
  return archived === bestPath.endsWith('.zst') ? null : !archived
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const CANONICAL_ROLLOUT = new RegExp(
  `^rollout-(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2})-(\\d{2})-(\\d{2})-${UUID}(_${UUID})?\\.jsonl$`
)

function isValidCalendarTimestamp(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): boolean {
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) {
    return false
  }
  const maxDay =
    month === 2
      ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
        ? 29
        : 28
      : month === 4 || month === 6 || month === 9 || month === 11
        ? 30
        : 31
  return day <= maxDay
}

/** Validates a canonical rollout filename once and reports its execution namespace and root status. */
export function parseCanonicalCodexRollout(
  filePath: string
): { namespace: string; name: string; isRoot: boolean } | null {
  const name = codexRolloutAliasName(lastPathSegment(filePath))
  const match = CANONICAL_ROLLOUT.exec(name)
  if (
    !match ||
    !isValidCalendarTimestamp(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6])
    )
  ) {
    return null
  }
  return {
    namespace: sessionFileExecutionNamespace(filePath),
    name,
    isRoot: match[7] === undefined
  }
}

export function canonicalCodexRolloutKey(filePath: string): string | null {
  const parsed = parseCanonicalCodexRollout(filePath)
  return parsed ? `${parsed.namespace}\0${parsed.name}` : null
}

export function codexRolloutHardlinkIdentity(file: {
  dev?: number
  ino?: number
  nlink?: number
}): string | null {
  const { dev, ino, nlink } = file
  if (
    typeof dev !== 'number' ||
    typeof ino !== 'number' ||
    typeof nlink !== 'number' ||
    !Number.isSafeInteger(dev) ||
    !Number.isSafeInteger(ino) ||
    !Number.isSafeInteger(nlink) ||
    nlink <= 1 ||
    // No filesystem assigns inode 0 to a file, so it cannot prove two paths share one.
    ino === 0
  ) {
    return null
  }
  return `${dev}:${ino}`
}

function skipTrailingSeparators(path: string, end: number): number {
  let cursor = end
  while (cursor > 0) {
    const ch = path.charCodeAt(cursor - 1)
    if (ch !== 47 && ch !== 92) {
      break
    }
    cursor -= 1
  }
  return cursor
}

function segmentStartBefore(path: string, end: number): number {
  let start = end
  while (start > 0) {
    const ch = path.charCodeAt(start - 1)
    if (ch === 47 || ch === 92) {
      break
    }
    start -= 1
  }
  return start
}

/** Prefer the real host home, then managed homes, so resume uses the canonical authentication lane. */
export function codexSessionRootRank(codexHome: string | null): number {
  if (codexHome === null) {
    return 0
  }
  const end1 = skipTrailingSeparators(codexHome, codexHome.length)
  if (end1 === 0) {
    return 2
  }
  const start1 = segmentStartBefore(codexHome, end1)
  if (end1 - start1 !== 4 || !codexHome.startsWith('home', start1)) {
    return 2
  }
  const end2 = skipTrailingSeparators(codexHome, start1)
  if (end2 === 0) {
    return 2
  }
  const start2 = segmentStartBefore(codexHome, end2)
  if (end2 - start2 === 18 && codexHome.startsWith('codex-runtime-home', start2)) {
    return 1
  }
  const end3 = skipTrailingSeparators(codexHome, start2)
  if (end3 === 0) {
    return 2
  }
  const start3 = segmentStartBefore(codexHome, end3)
  return end3 - start3 === 14 && codexHome.startsWith('codex-accounts', start3) ? 1 : 2
}

/** Prefer any live copy, since an archived one can be stale, then the preferred home. */
export function codexRolloutCopyRank(codexHome: string | null, filePath: string): number {
  return codexSessionRootRank(codexHome) + (isArchivedCodexRolloutPath(filePath) ? 3 : 0)
}

/**
 * Proven hardlink aliases must not consume parse budget; same-name copies still need session-ID proof.
 * Returns `candidates` itself when none is an alias.
 */
export function dedupeCodexRolloutFileAliases<T>(
  candidates: T[],
  accessors: CodexAliasAccessors<T>
): T[] {
  let bestByAlias: Map<string, { candidate: T; rank: number; filePath: string }> | undefined
  let aliased = false
  for (const candidate of candidates) {
    if (!accessors.isCodex(candidate)) {
      continue
    }
    const filePath = accessors.getFilePath(candidate)
    const fileName = lastPathSegment(filePath)
    if (!CODEX_ROLLOUT_FILE_NAME_PATTERN.test(fileName)) {
      continue
    }
    const hardlinkIdentity = accessors.getHardlinkIdentity(candidate)
    if (!hardlinkIdentity) {
      continue
    }
    const aliasKey = `${sessionFileExecutionNamespace(filePath)}\0${fileName}\0${hardlinkIdentity}`
    const rank = codexRolloutCopyRank(accessors.getCodexHome(candidate), filePath)
    bestByAlias ??= new Map()
    const best = bestByAlias.get(aliasKey)
    aliased ||= best !== undefined
    if (!best || rank < best.rank || (rank === best.rank && filePath < best.filePath)) {
      bestByAlias.set(aliasKey, { candidate, rank, filePath })
    }
  }
  if (!aliased || !bestByAlias) {
    return candidates
  }
  const aliases = bestByAlias
  return candidates.filter((candidate) => {
    if (!accessors.isCodex(candidate)) {
      return true
    }
    const fileName = lastPathSegment(accessors.getFilePath(candidate))
    const hardlinkIdentity = accessors.getHardlinkIdentity(candidate)
    if (!hardlinkIdentity) {
      return true
    }
    const best = aliases.get(
      `${sessionFileExecutionNamespace(accessors.getFilePath(candidate))}\0${fileName}\0${hardlinkIdentity}`
    )
    return !best || best.candidate === candidate
  })
}

// Match parse batch width; the WSL transcript gate separately serializes UNC reads.
const COPY_PROOF_READ_CONCURRENCY = 8

type CodexAliasAccessors<T> = {
  isCodex: (candidate: T) => boolean
  getFilePath: (candidate: T) => string
  getCodexHome: (candidate: T) => string | null
  getHardlinkIdentity: (candidate: T) => string | null
}

/**
 * Bounded metadata must prove copy identity; unreadable or ambiguous files stay alone.
 * Outranked copies are keyed by the surviving copy they fold into, so callers can retire their rows.
 */
export async function groupCodexRolloutCopyAliases<T>(
  candidates: readonly T[],
  accessors: CodexAliasAccessors<T>,
  readSessionMetaId: (filePath: string) => Promise<string | null>,
  signal?: AbortSignal
): Promise<{ survivors: readonly T[]; outranked: ReadonlyMap<T, readonly T[]> }> {
  const groups = new Map<string, T[]>()
  for (const candidate of candidates) {
    if (!accessors.isCodex(candidate)) {
      continue
    }
    const filePath = accessors.getFilePath(candidate)
    const fileName = lastPathSegment(filePath)
    if (!CODEX_ROLLOUT_FILE_NAME_PATTERN.test(fileName)) {
      continue
    }
    const key = `${sessionFileExecutionNamespace(filePath)}\0${codexRolloutAliasName(fileName)}`
    const group = groups.get(key)
    if (group) {
      group.push(candidate)
    } else {
      groups.set(key, [candidate])
    }
  }

  // Outranked copy -> the copy it folds into; proven hardlinks need no read.
  const outrankedBy = new Map<T, T>()
  const contested: T[] = []
  for (const [key, group] of groups) {
    if (group.length < 2) {
      continue
    }
    const physical = dedupeCodexRolloutFileAliases(group, accessors)
    if (physical !== group) {
      const twinByInode = new Map(physical.map((kept) => [hardlinkKey(kept, accessors), kept]))
      for (const candidate of group) {
        const inode = hardlinkKey(candidate, accessors)
        const twin = inode === null ? undefined : twinByInode.get(inode)
        if (twin !== undefined && twin !== candidate) {
          outrankedBy.set(candidate, twin)
        }
      }
      groups.set(key, physical)
    }
    // Batch across same-name groups so large mirrored histories do not serialize thousands of two-file reads.
    if (physical.length > 1) {
      contested.push(...physical)
    }
  }
  const identifiedIds = await mapWithConcurrency(
    contested,
    COPY_PROOF_READ_CONCURRENCY,
    async (candidate) => {
      throwIfAiVaultScanCancelled(signal)
      return readSessionMetaId(accessors.getFilePath(candidate))
    }
  )
  const idByCandidate = new Map<T, string | null>(
    contested.map((candidate, index) => [candidate, identifiedIds[index]])
  )

  for (const group of groups.values()) {
    if (group.length < 2) {
      continue
    }
    const bestById = new Map<string, { candidate: T; rank: number; filePath: string }>()
    for (const candidate of group) {
      const id = idByCandidate.get(candidate)
      if (!id) {
        continue
      }
      const filePath = accessors.getFilePath(candidate)
      const rank = codexRolloutCopyRank(accessors.getCodexHome(candidate), filePath)
      const best = bestById.get(id)
      if (
        !best ||
        rank < best.rank ||
        (rank === best.rank &&
          (codexLiveAliasBeats(filePath, best.filePath) ?? filePath < best.filePath))
      ) {
        bestById.set(id, { candidate, rank, filePath })
      }
    }
    for (const candidate of group) {
      const id = idByCandidate.get(candidate)
      const best = id ? bestById.get(id)?.candidate : undefined
      if (best !== undefined && best !== candidate) {
        outrankedBy.set(candidate, best)
      }
    }
  }

  const outranked = new Map<T, T[]>()
  for (const [candidate, outranker] of outrankedBy) {
    let preferred = outranker
    for (let next = outrankedBy.get(preferred); next !== undefined; next = outrankedBy.get(next)) {
      preferred = next
    }
    const copies = outranked.get(preferred)
    if (copies) {
      copies.push(candidate)
    } else {
      outranked.set(preferred, [candidate])
    }
  }
  return {
    survivors:
      outrankedBy.size === 0
        ? candidates
        : candidates.filter((candidate) => !outrankedBy.has(candidate)),
    outranked
  }
}

function hardlinkKey<T>(candidate: T, accessors: CodexAliasAccessors<T>): string | null {
  const identity = accessors.getHardlinkIdentity(candidate)
  return identity === null
    ? null
    : `${lastPathSegment(accessors.getFilePath(candidate))}\0${identity}`
}

export function codexSessionAliasKey(session: AiVaultSession): string | null {
  if (session.agent !== 'codex') {
    return null
  }
  const fileName = lastPathSegment(session.filePath)
  if (!CODEX_ROLLOUT_FILE_NAME_PATTERN.test(fileName)) {
    return null
  }
  return `${session.executionHostId}\0${sessionFileExecutionNamespace(session.filePath)}\0${session.sessionId}\0${codexRolloutAliasName(fileName)}`
}

export function codexSessionAliasBeats(candidate: AiVaultSession, best: AiVaultSession): boolean {
  const candidateRank = codexSessionRootRank(candidate.codexHome)
  const bestRank = codexSessionRootRank(best.codexHome)
  if (candidateRank !== bestRank) {
    return candidateRank < bestRank
  }
  const live = codexLiveAliasBeats(candidate.filePath, best.filePath)
  if (live !== null) {
    return live
  }
  const candidateTime = sessionSortTime(candidate)
  const bestTime = sessionSortTime(best)
  if (candidateTime !== bestTime) {
    return candidateTime > bestTime
  }
  return candidate.filePath < best.filePath
}
