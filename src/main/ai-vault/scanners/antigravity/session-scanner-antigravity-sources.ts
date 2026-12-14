import {
  appendChunkedAntigravityTranscripts,
  completeAntigravityTranscriptPairs,
  recordChunkOnlyAntigravityLogsDir
} from './antigravity-transcript-candidates'
import { recordAntigravityArtifactPath } from './antigravity-session-artifacts'
import { ANTIGRAVITY_HISTORY_ROOTS } from '../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  isAntigravityTranscriptPath,
  shouldDescendAntigravityBrainDirectory,
  shouldDescendAntigravityLogsDirectory
} from './session-scanner-antigravity-paths'
import { discoverFiles } from '../../discovery/session-scanner-discovery'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'
import type { AiVaultScanOptions, SessionFileDiscovery } from '../../session-scanner-types'
import { scopeWalksAgentFiles } from '../../scope/session-scope-cwd'

export function antigravityBrainRootDirs(
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[]
): string[] {
  const origins =
    options.includeAntigravityIdeSessions === true
      ? ANTIGRAVITY_HISTORY_ROOTS
      : (['antigravity-cli'] as const)
  const home = options.antigravityAppHome ?? homedir()
  return [
    options.antigravityBrainDir ?? join(home, '.gemini', 'antigravity-cli', 'brain'),
    ...(options.includeAntigravityIdeSessions === true &&
    (!options.antigravityBrainDir || options.antigravityAppHome)
      ? origins
          .filter((origin) => origin !== 'antigravity-cli')
          .map((origin) => join(home, '.gemini', origin, 'brain'))
      : []),
    // Unowned rows resume only as references, which clients without the opt-in would launch as agy IDs.
    ...(options.includeAntigravityIdeSessions === true && options.antigravityChatBrainDir
      ? [options.antigravityChatBrainDir]
      : []),
    ...wslHomeDirs.flatMap((homeDir) =>
      origins.map((origin) => join(homeDir, '.gemini', origin, 'brain'))
    )
  ]
}

export const ANTIGRAVITY_SESSION_SOURCE: AiVaultAgentSource = {
  rootDirs: antigravityBrainRootDirs,
  extensions: ['.jsonl'],
  filePredicate: isAntigravityTranscriptPath,
  directoryPredicate: shouldDescendAntigravityBrainDirectory
}

export function antigravityDiscoveries(
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery>[] {
  const rootDirs = antigravityBrainRootDirs(options, wslHomeDirs)
  const keepScopeFiles = scopeWalksAgentFiles('antigravity', options.scopePaths)
  return rootDirs.map((rootDir) => {
    const antigravityArtifactPaths = new Map<string, string>()
    const antigravityConversationIds = new Set<string>()
    const chunkOnlyLogsDirs: string[] = []
    return discoverFiles({
      rootDir,
      limit,
      agent: 'antigravity',
      issues,
      extensions: [...ANTIGRAVITY_SESSION_SOURCE.extensions],
      filePredicate: ANTIGRAVITY_SESSION_SOURCE.filePredicate,
      directoryPredicate: shouldDescendAntigravityLogsDirectory,
      onDirectoryEntries: (dirPath, entries) => {
        if (dirPath === rootDir) {
          for (const entry of entries) {
            antigravityConversationIds.add(entry.name)
          }
        }
        recordAntigravityArtifactPath(antigravityArtifactPaths, rootDir, dirPath, entries)
        recordChunkOnlyAntigravityLogsDir(chunkOnlyLogsDirs, rootDir, dirPath, entries)
      },
      keepScopeFiles,
      statCache: options.statCache,
      signal: options.signal
    })
      .then((discovery) =>
        appendChunkedAntigravityTranscripts(
          discovery,
          chunkOnlyLogsDirs,
          limit,
          keepScopeFiles,
          issues,
          options.signal,
          options.statCache
        )
      )
      .then((discovery) => completeAntigravityTranscriptPairs(discovery, issues))
      .then((discovery) => ({ ...discovery, antigravityArtifactPaths, antigravityConversationIds }))
  })
}
