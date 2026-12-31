import { readdir } from 'node:fs/promises'
import type { RuntimeHostPart } from '../../construction/runtime-host-part'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import { listenForPairedServerAsksIfWanted } from '../../orchestration/federation/paired-server-asks/paired-server-ask-listening'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import {
  legacyCompanionsPresent,
  legacyFilePresent
} from '../../../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-files'

type ServingRuntime = {
  parts: {
    host: Pick<RuntimeHostPart, 'openAgentSessionRecordStore'>
    commands: Pick<RuntimeCommands, 'startPullRequestWatches'>
  }
} & Parameters<typeof listenForPairedServerAsksIfWanted>[0]

const ABANDONED_DOMAIN_IMPORT_DIR_PATTERN = /^\.journal-domain-import-[1-9][0-9]*-[A-Za-z0-9]{6}$/

async function hasAbandonedDomainImportDirectory(stateDirectory: string): Promise<boolean> {
  try {
    const entries = await readdir(stateDirectory, { withFileTypes: true })
    return entries.some(
      (entry) => entry.isDirectory() && ABANDONED_DOMAIN_IMPORT_DIR_PATTERN.test(entry.name)
    )
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    return true
  }
}

export async function hasExistingChatJournal(
  stateDirectory = getProfileUserDataPath()
): Promise<boolean> {
  return (
    (await legacyFilePresent(journalDomainDatabasePath(stateDirectory))) ||
    (await legacyFilePresent(journalDatabasePath(stateDirectory)))
  )
}

async function hasPersistedChatJournalFiles(stateDirectory: string): Promise<boolean> {
  return (
    (await hasExistingChatJournal(stateDirectory)) ||
    (await hasAbandonedDomainImportDirectory(stateDirectory)) ||
    (await legacyCompanionsPresent(journalDatabasePath(stateDirectory)))
  )
}

function startOldChatHistoryCleanup(runtime: ServingRuntime): void {
  void (async () => {
    // Skip creating a fresh chat DB and spawning writer/reader workers on chat-free profiles.
    const { peekOpenedAgentSessionRecordStore } = await import('./agent-session-record-store-slot')
    if (isHostShuttingDown()) {
      return
    }
    if (!peekOpenedAgentSessionRecordStore()) {
      if (!(await hasPersistedChatJournalFiles(getProfileUserDataPath()))) {
        return
      }
      if (isHostShuttingDown()) {
        return
      }
    }
    await runtime.parts.host.openAgentSessionRecordStore()
  })().catch((error: unknown) => {
    createStructuredAgentSessionLogger().error(
      'old chat journal: not checked (chat store failed to open)',
      {
        scope: 'old-chat-history-cleanup-open',
        error
      }
    )
  })
}

export function agentSessionRecordStoreHostServing(runtime: ServingRuntime): void {
  if (isHostShuttingDown()) {
    return
  }
  startOldChatHistoryCleanup(runtime)
  runtime.parts.commands.startPullRequestWatches({ admit: true })
  listenForPairedServerAsksIfWanted(runtime)
  // Desktop and headless hosts both serve through here; a naming home a crash or a failed removal
  // left may hold a copy of the agent's login, whatever the naming settings now say.
  void import('../../../agent-acp/acp-text-task-homes-at-launch')
    .then(({ sweepAcpTextTaskHomesAtLaunch }) => sweepAcpTextTaskHomesAtLaunch())
    .catch((error: unknown) => console.warn('[acp-text-task] Launch sweep failed:', error))
}
