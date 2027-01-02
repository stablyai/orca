import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { SessionFileCandidate } from '../../session-scanner-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { HermesChatTranscriptPage } from '../../../native-chat/transcript-history/hermes/transcript-hermes-sqlite'
import {
  listForHost,
  parseForHost,
  readNativeChatForHost,
  type SqliteListArgs,
  type SqliteParseArgs
} from '../opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'

// Hermes' state.db is read by the same off-thread SQLite reader as OpenCode's stores, WSL guests included.

export const listHermesSqliteSessionsViaWorker = (
  args: SqliteListArgs
): Promise<SessionFileCandidate[]> => listForHost({ ...args, agent: 'hermes' })

export const parseHermesSqliteSessionViaWorker = (
  args: SqliteParseArgs
): Promise<AiVaultSession | null> => parseForHost({ ...args, agent: 'hermes' })

/** A Hermes conversation as chat history, for a chat that takes the conversation over. */
export async function readHermesChatTranscriptViaWorker(
  args: { dbPath: string; sessionId: string },
  signal?: AbortSignal
): Promise<NativeChatMessage[] | null> {
  const value = await readNativeChatForHost({ ...args, kind: 'hermes-history' }, signal)
  if (value !== null && !Array.isArray(value)) {
    throw new Error('Invalid Hermes transcript')
  }
  return value
}

/** A page of a Hermes conversation, newest page first, plus folded row-ID aliases for at-rest overlap matching. */
export async function readHermesChatTranscriptWithAliasesViaWorker(
  args: { dbPath: string; sessionId: string; limit: number; olderThan?: string },
  signal?: AbortSignal
): Promise<HermesChatTranscriptPage | null> {
  const value = await readNativeChatForHost(
    { ...args, kind: 'hermes-history', includeAliases: true },
    signal
  )
  if (value !== null && !('aliasIdsByMessageId' in value)) {
    throw new Error('Invalid Hermes transcript page')
  }
  return value
}

/** Whether a Hermes store holds the session, without reading its messages. */
export async function hasHermesSessionViaWorker(args: {
  dbPath: string
  sessionId: string
}): Promise<boolean> {
  const value = await readNativeChatForHost({ ...args, kind: 'hermes-exists' })
  if (value === null || !('exists' in value)) {
    throw new Error('Invalid Hermes session check')
  }
  return value.exists
}
