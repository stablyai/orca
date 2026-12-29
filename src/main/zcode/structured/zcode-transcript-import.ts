import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import type { StructuredAgentTranscriptImport } from '../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { admitTranscriptPath } from '../../native-chat/transcript-discovery/transcript-path-admission'
import {
  zcodeDatabaseOverride,
  zcodeSessionStorage,
  zcodeStorageHome
} from './launch/zcode-session-storage'

export const ZCODE_TRANSCRIPT_IMPORT: StructuredAgentTranscriptImport = {
  readableContext: { kind: 'container' },
  conversationStore: ({ accountHome, launchEnv }) =>
    zcodeSessionStorage(accountHome, launchEnv).ZCODE_SESSION_DB_PATH,
  accountHomeCandidates: ({ selectedAccountHome, launchEnv = process.env }) => {
    const selected = zcodeSessionStorage(selectedAccountHome, launchEnv)
    const standard = join(homedir(), '.zcode')
    const storage = process.env.ZCODE_STORAGE_DIR?.trim()
    const discoveryHome = storage && isAbsolute(storage) ? storage : standard
    const override = zcodeDatabaseOverride(process.env)
    // Only host-known stores are eligible. A history row can select one, never supply a new path.
    const candidates = [
      zcodeStorageHome(selected.ZCODE_STORAGE_DIR, selected.ZCODE_SESSION_DB_PATH),
      zcodeStorageHome(selected.ZCODE_STORAGE_DIR),
      ...(override && isAbsolute(override) ? [zcodeStorageHome(discoveryHome, override)] : []),
      zcodeStorageHome(discoveryHome),
      zcodeStorageHome(standard)
    ]
    return candidates.filter(
      (home, index) =>
        candidates.findIndex((other) => other.zcodeSessionDbPath === home.zcodeSessionDbPath) ===
        index
    )
  },
  admitTranscriptPath: async ({ store: dbPath, transcriptPath }) => {
    const [expected, actual] = await Promise.all([
      admitTranscriptPath(dirname(dbPath), dbPath),
      admitTranscriptPath(dirname(dbPath), transcriptPath)
    ])
    return expected && actual && expected.path === actual.path ? actual.path : null
  },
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
