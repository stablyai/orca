import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  absoluteConversationStore,
  type StructuredAgentTranscriptImport
} from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'

// ZCode stores conversations in SQLite at `<ZCODE_STORAGE_DIR>/cli/db/db.sqlite`
// (or directly at `ZCODE_SESSION_DB_PATH` / `ZCODE_SESSION_DB`).
function zcodeCliStore(launchEnv: NodeJS.ProcessEnv): string | null {
  const explicitDb = launchEnv.ZCODE_SESSION_DB_PATH?.trim() || launchEnv.ZCODE_SESSION_DB?.trim()
  if (explicitDb) {
    return absoluteConversationStore(explicitDb)
  }
  const storageDir =
    launchEnv.ZCODE_STORAGE_DIR?.trim() ||
    join(
      process.platform === 'win32' ? launchEnv.USERPROFILE?.trim() || homedir() : homedir(),
      '.zcode'
    )
  return absoluteConversationStore(join(storageDir, 'cli', 'db', 'db.sqlite'))
}

export const ZCODE_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = {
  readableContext: { kind: 'container' },
  conversationStore: ({ accountHome, launchEnv }) => {
    const home = agentSessionAccountHomePath(accountHome)
    return zcodeCliStore(home ? { ...launchEnv, ZCODE_STORAGE_DIR: home } : launchEnv)
  },
  accountHomeCandidates: ({ selectedAccountHome }) => [selectedAccountHome],
  admitTranscriptPath: async ({ store: dbPath, transcriptPath }) =>
    transcriptPath === dbPath ? dbPath : null,
  findTranscript: async ({ providerSessionId, store: dbPath }) => {
    try {
      if (!(await stat(dbPath)).isFile()) {
        return null
      }
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ) {
        return null
      }
      throw error
    }
    const { parseForHost } =
      await import('../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn')
    const session = await parseForHost({
      dbPath,
      sessionId: providerSessionId,
      platform: process.platform,
      agent: 'zcode'
    })
    return session ? dbPath : null
  }
}
