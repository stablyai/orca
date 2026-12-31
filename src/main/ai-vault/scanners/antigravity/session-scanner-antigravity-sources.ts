import { ANTIGRAVITY_HISTORY_ROOTS } from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import {
  isAntigravityTranscriptPath,
  shouldDescendAntigravityBrainDirectory,
  shouldDescendAntigravitySessionSlotDirectory
} from './session-scanner-antigravity-paths'
import type { AiVaultAgentSource } from '../../discovery/ai-vault-agent-source'
import type { AiVaultScanOptions, SessionFileDiscovery } from '../../session-scanner-types'
import { scopeWalksAgentFiles } from '../../scope/session-scope-cwd'
import type { PreparedOrcaJournalDiscovery } from '../orca-journal/session-scanner-orca-journal-sources'
import { discoverAntigravityBrainRoot } from './antigravity-brain-discovery'
import { discoverAntigravitySessionSlotRoot } from './antigravity-slot-discovery'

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

export const ANTIGRAVITY_SESSION_SLOT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options) => [...(options.antigravitySessionSlotsDirs ?? [])],
  extensions: ['.jsonl'],
  filePredicate: isAntigravityTranscriptPath,
  directoryPredicate: shouldDescendAntigravitySessionSlotDirectory
}

export function antigravityDiscoveries(
  options: AiVaultScanOptions,
  wslHomeDirs: readonly string[],
  limit: number,
  issues: AiVaultScanIssue[],
  preparedJournal?: Promise<PreparedOrcaJournalDiscovery | null>
): Promise<SessionFileDiscovery>[] {
  const keepScopeFiles = scopeWalksAgentFiles('antigravity', options.scopePaths)
  return [
    ...antigravityBrainRootDirs(options, wslHomeDirs).map((rootDir) =>
      discoverAntigravityBrainRoot({
        rootDir,
        limit,
        keepScopeFiles,
        issues,
        options
      })
    ),
    ...(options.antigravitySessionSlotsDirs ?? []).map((slotsRoot) =>
      discoverAntigravitySessionSlotRoot({
        slotsRoot,
        limit,
        keepScopeFiles,
        issues,
        options,
        preparedJournal
      })
    )
  ]
}
