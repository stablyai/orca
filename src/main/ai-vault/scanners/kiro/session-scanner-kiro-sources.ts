import { join } from 'node:path'
import { resolveKiroHomeDir } from '../../../../shared/agent-launch/environment/kiro-home'
import { defaultAgentHomeDir } from '../../../../shared/app-profiles/app-profile-homes'
import {
  kiroTranscriptPathForMetadata,
  kiroV3TranscriptPathForManifest
} from '../../../../shared/ai-vault/session-display/ai-vault-session-log-resource'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'
import { sessionRootDirs } from '../../discovery/session-scanner-roots'
import { isKiroSessionMetadataPath } from './session-scanner-kiro-parser'
import {
  isKiroV3SessionManifestPath,
  kiroV3SessionDirectoryPredicate
} from './session-scanner-kiro-v3-parser'

function uniqueNormalizedDirs(dirs: readonly string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const dir of dirs) {
    const key = normalizeRuntimePathForComparison(dir)
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(dir)
    }
  }
  return unique
}

function defaultKiroV3SessionsDirs(): string[] {
  // kiro-cli >= 2.31 writes V3 sessions under $KIRO_HOME/sessions; older V3 builds wrote ~/.kiro/sessions.
  return uniqueNormalizedDirs([
    join(resolveKiroHomeDir(), 'sessions'),
    join(defaultAgentHomeDir('KIRO_HOME', '.kiro'), 'sessions')
  ])
}

/** Kiro V2 flat `sessions/cli/<uuid>.json` plus V3 `sessions/<hash>/sess_<uuid>/session.json`. */
export const KIRO_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) => {
    const v2Roots = sessionRootDirs(
      options.kiroSessionsDir ?? join(resolveKiroHomeDir(), 'sessions', 'cli'),
      wslHomeDirs,
      ['.kiro', 'sessions', 'cli']
    )
    const v3HostRoots = options.kiroV3SessionsDir
      ? [options.kiroV3SessionsDir]
      : defaultKiroV3SessionsDirs()
    const v3WslRoots = wslHomeDirs.map((homeDir) => join(homeDir, '.kiro', 'sessions'))
    return uniqueNormalizedDirs([...v2Roots, ...v3HostRoots, ...v3WslRoots])
  },
  extensions: ['.json'],
  filePredicate: (filePath) =>
    isKiroSessionMetadataPath(filePath) || isKiroV3SessionManifestPath(filePath),
  contentDependencyPath: (filePath) =>
    isKiroV3SessionManifestPath(filePath)
      ? kiroV3TranscriptPathForManifest(filePath)
      : kiroTranscriptPathForMetadata(filePath),
  directoryPredicate: kiroV3SessionDirectoryPredicate,
  // Deduplicate symlinked/junctioned KIRO_HOME vs ~/.kiro roots.
  dedupeRealRootDirs: true
}
