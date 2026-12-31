import { pairAntigravityTranscriptCandidates } from '../scanners/antigravity/antigravity-transcript-candidates'
import { readCodexRolloutSessionMetaId } from '../../codex/history/rollouts/codex-rollout-session-meta'
import {
  codexRolloutCopyRank,
  codexRolloutHardlinkIdentity,
  canonicalCodexRolloutKey,
  dedupeCodexRolloutFileAliases,
  groupCodexRolloutCopyAliases
} from '../scanners/codex/codex-session-root-dedup'
import {
  antigravityHistoryPathForBrainDir,
  antigravityHistoryPathFromTranscriptPath
} from '../scanners/antigravity/session-scanner-antigravity-paths'
import { isOrcaJournalSessionPath } from '#shared/ai-vault/session-display/orca-journal-session-path'
import { codexHomeForSessionsDir } from '../scanners/codex/session-scanner-codex-paths'
import { DEFAULT_CODEX_HOME_DIR } from './session-scanner-agent-sources'
import type {
  AiVaultScanOptions,
  FileWithMtime,
  SessionFileCandidate,
  SessionFileChoice,
  SessionFileDiscovery
} from '../session-scanner-types'

export function discoveryFileCandidates(
  discovery: SessionFileDiscovery,
  files: readonly FileWithMtime[],
  options: AiVaultScanOptions
): SessionFileCandidate[] {
  const codexHome =
    discovery.agent === 'codex' && !discovery.orcaJournal
      ? codexHomeForSessionsDir(
          discovery.rootDir,
          options.defaultCodexHomeDir ?? DEFAULT_CODEX_HOME_DIR
        )
      : null
  const fallbackAntigravityHistoryPath =
    discovery.agent === 'antigravity' && !discovery.orcaJournal
      ? antigravityHistoryPathForBrainDir(discovery.rootDir)
      : undefined
  return files.map((file) => ({
    agent: discovery.agent,
    file,
    codexHome,
    antigravityHistoryPath:
      discovery.agent === 'antigravity' && !discovery.orcaJournal
        ? (antigravityHistoryPathFromTranscriptPath(file.path) ?? fallbackAntigravityHistoryPath)
        : undefined,
    ...(discovery.orcaJournal && options.folderWorkspacePathsById
      ? { folderWorkspacePathsById: options.folderWorkspacePathsById }
      : {}),
    ...(discovery.orcaJournal && options.taskFolderRootsByWorkspaceId
      ? { taskFolderRootsByWorkspaceId: options.taskFolderRootsByWorkspaceId }
      : {})
  }))
}

const CODEX_ALIAS_ACCESSORS = {
  isCodex: (candidate: SessionFileCandidate) =>
    candidate.agent === 'codex' && !isOrcaJournalSessionPath(candidate.file.path),
  getFilePath: (candidate: SessionFileCandidate) => candidate.file.path,
  getCodexHome: (candidate: SessionFileCandidate) => candidate.codexHome,
  getHardlinkIdentity: (candidate: SessionFileCandidate) =>
    codexRolloutHardlinkIdentity(candidate.file)
}

/** Keeps one rollout per hardlink, in its preferred Codex home; reads no files. */
export function dropCodexHardlinkAliases(
  candidates: SessionFileCandidate[]
): SessionFileCandidate[] {
  return dedupeCodexRolloutFileAliases(candidates, CODEX_ALIAS_ACCESSORS)
}

// OMP inherits PI_CODING_AGENT_DIR; the Pi parse labels the OMP transcripts it reads, so read each once.
function dropOmpCandidatesListedByPi(
  candidates: readonly SessionFileCandidate[]
): SessionFileCandidate[] {
  const piPaths = new Set(
    candidates.flatMap((candidate) => (candidate.agent === 'pi' ? [candidate.file.path] : []))
  )
  return candidates.filter(
    (candidate) => candidate.agent !== 'omp' || !piPaths.has(candidate.file.path)
  )
}

export async function sessionCandidatesFromDiscoveries(
  discoveries: SessionFileDiscovery[],
  options: AiVaultScanOptions
): Promise<SessionFileChoice[]> {
  const physical = dropOmpCandidatesListedByPi(
    discoveries.flatMap((discovery) => discoveryFileCandidates(discovery, discovery.files, options))
  ).sort((left, right) => right.file.mtimeMs - left.file.mtimeMs)
  // Hardlink aliases share a file name, so inodes are compared only within a name group.
  const canonical = new Map<string, SessionFileCandidate[]>()
  const legacy: SessionFileCandidate[] = []
  for (const candidate of physical) {
    const key = candidate.agent === 'codex' ? canonicalCodexRolloutKey(candidate.file.path) : null
    if (key === null) {
      legacy.push(candidate)
    } else {
      const group = canonical.get(key)
      if (group) {
        group.push(candidate)
      } else {
        canonical.set(key, [candidate])
      }
    }
  }
  const statCache = options.statCache
  const readLegacyMetaId = async (
    filePath: string,
    candidate: SessionFileCandidate
  ): Promise<string | null> => {
    const cached = statCache?.cachedCodexMetaId(candidate.file)
    if (cached !== undefined) {
      return cached
    }
    const id = await readCodexRolloutSessionMetaId(filePath, options.signal, 'scan')
    statCache?.rememberCodexMetaId(candidate.file, id)
    return id
  }
  const proven = await groupCodexRolloutCopyAliases(
    legacy,
    CODEX_ALIAS_ACCESSORS,
    readLegacyMetaId,
    options.signal
  )
  const candidates: SessionFileChoice[] = proven.survivors.map((preferred) => {
    const outrankedCopies = proven.outranked.get(preferred)
    return outrankedCopies
      ? { ...preferred, alternatives: [preferred], outrankedCopies }
      : preferred
  })
  for (const named of canonical.values()) {
    const group = named.length > 1 ? dropCodexHardlinkAliases(named) : named
    const kept = group === named ? null : new Set(group)
    const outrankedCopies = kept ? named.filter((candidate) => !kept.has(candidate)) : []
    group.sort(
      (a, b) =>
        Number(a.file.sizeBytes === 0) - Number(b.file.sizeBytes === 0) ||
        codexRolloutCopyRank(a.codexHome, a.file.path) -
          codexRolloutCopyRank(b.codexHome, b.file.path) ||
        Number(a.file.path.endsWith('.zst')) - Number(b.file.path.endsWith('.zst')) ||
        (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0)
    )
    if (outrankedCopies.length > 0) {
      candidates.push({ ...group[0], alternatives: group, outrankedCopies })
    } else {
      candidates.push(group.length === 1 ? group[0] : { ...group[0], alternatives: group })
    }
  }
  candidates.sort((a, b) => b.file.mtimeMs - a.file.mtimeMs)
  return pairAntigravityTranscriptCandidates(candidates)
}
