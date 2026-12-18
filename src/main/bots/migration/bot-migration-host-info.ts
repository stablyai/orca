// Shared host identity, profile account resolution, and attachment-root lookups for bot migration.
import { hostname } from 'node:os'
import type { BotMigrationHostSummary } from '../../../shared/bots/bot-migration'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { resolveOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  getPublishedHostDescriptor,
  loadOrCreateHostInstallationId
} from '../../runtime/hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { BotMigrationRuntimeDeps } from './bot-migration-runtime-deps'
import type { BotMigrationJournalStore } from './bot-migration-journal-store'
import type { BotWorkRemote } from '../bot-work-ops'

export type MigrationHostRuntime = {
  getRuntimeId?: () => string
  readStoreInstallationId?: () => Promise<string | undefined>
  requireStore?: () => RuntimeStore
  migrationStore?: RuntimeStore | null
  botMigration?: Pick<
    BotMigrationRuntimeDeps,
    'botMigrationJournal' | 'migrationProfileAccountUserId'
  > & {
    botWorkStore: () => Pick<
      BotWorkRemote,
      'exportBotMigration' | 'importBotMigration' | 'liveRows'
    >
  }
  botMigrationJournal?: BotMigrationJournalStore
  botWorkStore?: () => Pick<BotWorkRemote, 'exportBotMigration' | 'importBotMigration' | 'liveRows'>
  migrationProfileAccountUserId?: () => Promise<string | null> | string | null
  attachmentStoreRoot?: string
  overrideBotsRoot?: string
  overrideAccountUserId?: string | null
  overrideComputerName?: string
}

export function resolveMigrationJournal(runtime: MigrationHostRuntime): BotMigrationJournalStore {
  const journal = runtime.botMigration?.botMigrationJournal ?? runtime.botMigrationJournal
  if (!journal) {
    throw new Error('Bot migration journal is unavailable on this runtime.')
  }
  return journal
}

export function resolveMigrationBotWorkStore(
  runtime: MigrationHostRuntime
): Pick<BotWorkRemote, 'exportBotMigration' | 'importBotMigration' | 'liveRows'> {
  const work = runtime.botMigration?.botWorkStore?.() ?? runtime.botWorkStore?.()
  if (!work) {
    throw new Error('Bot work store is unavailable on this runtime.')
  }
  return work
}

export function resolveRuntimeStore(
  runtime: Pick<MigrationHostRuntime, 'requireStore' | 'migrationStore'>
): RuntimeStore | null {
  if (runtime.migrationStore) {
    return runtime.migrationStore
  }
  try {
    return runtime.requireStore?.() ?? null
  } catch {
    return null
  }
}

export function resolveRuntimeProfileUserDataPath(
  runtime: Pick<MigrationHostRuntime, 'requireStore' | 'migrationStore'>
): string {
  return resolveRuntimeStore(runtime)?.getProfileStorageDirectory?.() ?? getProfileUserDataPath()
}

export function resolveRuntimeAttachmentRoot(
  runtime: Pick<MigrationHostRuntime, 'attachmentStoreRoot'>
): string {
  if (runtime.attachmentStoreRoot) {
    return runtime.attachmentStoreRoot
  }
  const activeStore = getAgentSessionAttachmentStore()
  if (activeStore && 'rootDir' in activeStore && typeof activeStore.rootDir === 'string') {
    return activeStore.rootDir
  }
  return agentSessionAttachmentStoreRoot(getProfileUserDataPath())
}

export async function resolveHostAccountUserId(
  runtime: Pick<
    MigrationHostRuntime,
    'botMigration' | 'migrationProfileAccountUserId' | 'overrideAccountUserId'
  >
): Promise<string | null> {
  if (runtime.overrideAccountUserId !== undefined) {
    return runtime.overrideAccountUserId
  }
  const signIn = await resolveOrcaServerSignIn().catch(() => null)
  if (signIn) {
    const status = signIn.status()
    if (status.state === 'signed-in' && status.userId) {
      return status.userId
    }
  }
  return (
    (await runtime.botMigration?.migrationProfileAccountUserId?.()) ??
    (await runtime.migrationProfileAccountUserId?.()) ??
    null
  )
}

export async function resolveHostMigrationSummary(
  runtime: MigrationHostRuntime
): Promise<BotMigrationHostSummary> {
  const runtimeId = runtime.getRuntimeId?.() ?? 'local'
  const installationId =
    getPublishedHostDescriptor(runtimeId)?.installationId ??
    (await runtime.readStoreInstallationId?.().catch(() => undefined)) ??
    (await loadOrCreateHostInstallationId(getCanonicalUserDataPath()))

  const settingsMachine = resolveRuntimeStore(runtime)?.getSettings?.().machineName
  const computerName =
    runtime.overrideComputerName ??
    (typeof settingsMachine === 'string' && settingsMachine.trim()
      ? settingsMachine.trim()
      : null) ??
    (hostname() || 'This computer')

  const accountUserId = await resolveHostAccountUserId(runtime)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

  return {
    installationId,
    computerName,
    accountUserId,
    platform: process.platform,
    timezone
  }
}
