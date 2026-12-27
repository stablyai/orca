import { isAbsolute, join } from 'node:path'
import { ANTIGRAVITY_HISTORY_ROOTS } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { isWslBackedPath } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { claudeProfileHistoryDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { getCachedWslDistros, hasCachedWslDistros } from '../../wsl/discovery/distro-catalog'
import {
  listLastKnownRunningWslHomeDirs,
  readRunningWslHomeDirsUnlessStopped
} from '../../wsl/discovery/wsl-home-unless-stopped'
import { filterPathsToRunningWslDistrosAsync } from '../../wsl/filesystem/wsl-running-path-filter'
import type { AiVaultScanOptions } from '../session-scanner-types'
import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { managedOpenCodeAccountDataDirs } from '../../opencode/accounts/opencode-managed-account-data-dirs'
import { antigravityChatBrainDir } from '../../antigravity/chat/antigravity-chat-home'
import { antigravitySessionSlotRoots } from '../../antigravity/sessions/antigravity-session-slot-lookup'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-host-database'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { defaultDevinCliDirectory } from '../scanners/devin/session-scanner-devin-sources'
import { prepareOpenCodeWslReaders } from '../scanners/opencode/reader-transport/opencode-wsl-runtime-preparation'
import {
  aiVaultKnownWorkspaceStore,
  getAiVaultSessionSources
} from './ai-vault-session-sources-registry'
import { knownLocalWorkspacePaths } from './known-workspace-paths'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  resolveVibeHistoryStores,
  vibeLegacyPrefixesByRoot
} from '../../native-chat/transcript-history/mistral-vibe/vibe-history-stores'

export {
  configureAiVaultSessionSources,
  resetAiVaultSessionSourcesForTests,
  type AiVaultSessionSources
} from './ai-vault-session-sources-registry'

type LocalAiVaultScanRoots = Required<
  Pick<AiVaultScanOptions, 'additionalCodexSessionsDirs' | 'wslHomeDirs'>
> &
  Pick<
    AiVaultScanOptions,
    | 'executionHostId'
    | 'wslOpenCodeReaders'
    | 'claudeProfileProjectsDirs'
    | 'opencodeAccountDataDirs'
    | 'devinAccountCliDirs'
    | 'mistralVibeSessionDirs'
    | 'mistralVibeLegacyPrefixes'
    | 'museAccountSessionsDirs'
    | 'antigravityChatBrainDir'
    | 'antigravitySessionSlotsDirs'
    | 'orcaJournalDbPath'
    | 'folderWorkspacePathsById'
    | 'taskFolderRootsByWorkspaceId'
  >

/** Resolve fresh WSL roots for both listing and indexing; distros can start or stop between scans. */
export async function localAiVaultScanRoots(): Promise<LocalAiVaultScanRoots> {
  return (await resolveLocalAiVaultScanRoots()).roots
}

/** Search always indexes Antigravity IDE/Hub roots too, so prepare WSL summary readers for all of them. */
export async function localSessionSearchScanRoots(): Promise<LocalAiVaultScanRoots> {
  return (
    await resolveLocalAiVaultScanRoots({
      includeAntigravitySummaryReaders: true,
      includeAntigravityIdeSessions: true
    })
  ).roots
}

/** `wslConfirmed` is false when no confirmed running list was read: WSL rows are then unknown, not gone. */
export async function resolveLocalAiVaultScanRoots(options?: {
  scopePaths?: readonly string[]
  includeAntigravitySummaryReaders?: boolean
  includeAntigravityIdeSessions?: boolean
  signal?: AbortSignal
}): Promise<{
  roots: LocalAiVaultScanRoots
  wslConfirmed: boolean
}> {
  const [additionalCodexHomes, wsl] = await Promise.all([
    // Confirmed only: a stale list could name a distro that stopped; a failed probe drops WSL homes.
    filterPathsToRunningWslDistrosAsync(configuredAdditionalCodexHomePaths(), {
      requireConfirmed: true
    }).catch(() => configuredAdditionalCodexHomePaths().filter((home) => !isWslUncPath(home))),
    scanWslHomeDirs()
  ])
  const devinAccountCliDirs = managedDevinCliDirectories()
  const folderWorkspacePathsById = getAiVaultSessionSources().getFolderWorkspacePathsById?.()
  const knownWorkspaceStore = aiVaultKnownWorkspaceStore()
  // A relative Vibe save_dir lives in each launch folder: resolve it for every folder known here.
  const vibeStores = await resolveVibeHistoryStores(
    [
      ...(options?.scopePaths ?? []),
      ...Object.values(folderWorkspacePathsById ?? {}),
      ...(knownWorkspaceStore ? knownLocalWorkspacePaths(knownWorkspaceStore) : [])
    ].filter((path) => isAbsolute(path) && !isWslBackedPath(path)),
    options?.signal
  )
  const antigravityOrigins =
    options?.includeAntigravitySummaryReaders === true
      ? options.includeAntigravityIdeSessions === true
        ? ANTIGRAVITY_HISTORY_ROOTS
        : (['antigravity-cli'] as const)
      : ([] as const)
  const wslAntigravitySummaryDbs = wsl.homes.flatMap((home) =>
    antigravityOrigins.map((origin) => join(home, '.gemini', origin, 'conversation_summaries.db'))
  )
  return {
    wslConfirmed: wsl.confirmed,
    roots: {
      additionalCodexSessionsDirs: additionalCodexHomes.map((homePath) =>
        join(homePath, 'sessions')
      ),
      wslHomeDirs: wsl.homes,
      // Scanner workers have no account router; supply profile roots from this process.
      claudeProfileProjectsDirs: claudeProfileHistoryDirs('projects'),
      opencodeAccountDataDirs: managedOpenCodeAccountDataDirs(),
      devinAccountCliDirs,
      mistralVibeSessionDirs: vibeStores.map((store) => store.rootDir),
      mistralVibeLegacyPrefixes: await waitForPromiseWithSignal(
        vibeLegacyPrefixesByRoot(vibeStores),
        options?.signal
      ),
      museAccountSessionsDirs: managedMuseSessionsDirectories(),
      // The chat host's state root, as structured-session-account-home resolves it.
      antigravityChatBrainDir: antigravityChatBrainDir(getProfileUserDataPath()),
      antigravitySessionSlotsDirs: antigravitySessionSlotRoots(getProfileUserDataPath()),
      orcaJournalDbPath: journalDomainDatabasePath(getProfileUserDataPath()),
      ...(folderWorkspacePathsById ? { folderWorkspacePathsById } : {}),
      ...(getAiVaultSessionSources().getTaskFolderRootsByWorkspaceId
        ? {
            taskFolderRootsByWorkspaceId:
              getAiVaultSessionSources().getTaskFolderRootsByWorkspaceId!()
          }
        : {}),
      wslOpenCodeReaders: await prepareOpenCodeWslReaders(wsl.homes, [
        ...[defaultDevinCliDirectory(), ...devinAccountCliDirs].map((dir) =>
          join(dir, 'sessions.db')
        ),
        ...wslAntigravitySummaryDbs
      ]),
      // Runtime-addressed callers restamp host-local results at the RPC edge instead of rescanning.
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }
  }
}

function managedDevinCliDirectories(): string[] {
  try {
    return getManagedDataAccountService()
      .transcriptEnvironments('devin')
      .map((env) => join(env.XDG_DATA_HOME, 'devin', 'cli'))
  } catch (error) {
    console.warn('[ai-vault] Could not read Devin managed accounts:', error)
    return []
  }
}

function managedMuseSessionsDirectories(): string[] {
  try {
    return getManagedDataAccountService()
      .transcriptEnvironments('muse')
      .map((env) => join(env.XDG_DATA_HOME, 'muse', 'sessions'))
  } catch (error) {
    console.warn('[ai-vault] Could not read Muse managed accounts:', error)
    return []
  }
}

/** Resume validation must use the same extra Codex homes that discovery lists. */
export function configuredAdditionalCodexHomePaths(): readonly string[] {
  return getAiVaultSessionSources().getAdditionalCodexHomePaths?.() ?? []
}

/** Trust cached absence of any distro; otherwise a confirmed running list. */
async function scanWslHomeDirs(): Promise<{ homes: string[]; confirmed: boolean }> {
  if (
    process.platform !== 'win32' ||
    (hasCachedWslDistros() && getCachedWslDistros()?.length === 0)
  ) {
    return { homes: [], confirmed: true }
  }
  return readRunningWslHomeDirsUnlessStopped()
}

/** WSL homes for work that reads inside them: a stopped distro's home is absent, not refused. */
export async function getAiVaultWslScanHomeDirs(): Promise<string[]> {
  return (await scanWslHomeDirs()).homes
}

/**
 * WSL roots for checking a path a user act names (delete, subagent listing): a containment check
 * reads nothing, so a failed probe must not narrow them and keeps the last-known-good list.
 */
export async function getAiVaultWslHomeDirs(): Promise<string[]> {
  if (
    process.platform !== 'win32' ||
    (hasCachedWslDistros() && getCachedWslDistros()?.length === 0)
  ) {
    return []
  }
  return listLastKnownRunningWslHomeDirs()
}
