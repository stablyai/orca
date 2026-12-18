// Runtime support factory keeping OrcaRuntimeWithBots compact and focused.

import { readFile } from 'node:fs/promises'
import { botWorkStoreFile, type BotWorkRemote } from '../bot-work-ops'
import type { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { BotMigrationJournalStore } from './bot-migration-journal-store'
import { normalizeProfileIndex } from '../../orca-profiles/profile-index-schema'
import {
  getOrcaProfileIndexPath,
  getProfileUserDataPath
} from '../../orca-profiles/profile-storage-paths'

export type BotMigrationRuntimeDeps = {
  botMigrationJournal: BotMigrationJournalStore
  botWorkStore: () => BotWorkRemote
  migrationProfileAccountUserId: () => Promise<string | null>
}

export { createBotMigrationRuntimeDeps as botMoveDeps }

async function readProfileAccountId(
  profileId: string,
  userDataPath: string
): Promise<string | null> {
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  const read = async (file: string) => {
    try {
      return normalizeProfileIndex(JSON.parse(await readFile(file, 'utf8')))
    } catch {
      return null
    }
  }
  const index = (await read(indexPath)) ?? (await read(`${indexPath}.bak`))
  return index?.profiles.find((profile) => profile.id === profileId)?.cloud?.userId ?? null
}

/** Builds per-runtime migration helpers for durable journals, bot-work stores, and Orca account identity. */
export function createBotMigrationRuntimeDeps(
  botsDb: BotsDbWorkerClient,
  storeGetterOrDir: () =>
    | { getProfileStorageDirectory?: () => string }
    | string
    | null
    | undefined = () => undefined,
  servedProfileId: () => string | null | undefined = () => null
): BotMigrationRuntimeDeps {
  const resolveJournalDir = (): string => {
    const val = storeGetterOrDir()
    if (typeof val === 'string') {
      return val
    }
    return val?.getProfileStorageDirectory?.() ?? getProfileUserDataPath()
  }
  const resolveRootDataDir = (): string => {
    const val = storeGetterOrDir()
    return typeof val === 'string' ? val : getProfileUserDataPath()
  }
  return {
    botMigrationJournal: new BotMigrationJournalStore(resolveJournalDir),
    botWorkStore: () => botsDb.work(botWorkStoreFile(resolveRootDataDir())),
    migrationProfileAccountUserId: async () => {
      const profileId = servedProfileId()
      return profileId ? readProfileAccountId(profileId, resolveRootDataDir()) : null
    }
  }
}
