import { join } from 'node:path'
import SyncDatabase from '../../sqlite/sync-database'
import { readAgentStateFileSync } from '../../codex/configuration/agent-state-file-reader'
import { readCodexTopLevelModelProvider } from '../../codex/structured/launch/codex-model-provider-config'
import {
  findNewestCodexStateDbPath,
  resolveCodexSqliteHome
} from '../../codex/history/index/codex-state-db'

const CODEX_DEFAULT_PROVIDER = 'openai'
// A Codex writing the shared index meanwhile holds the lock only briefly.
const BUSY_TIMEOUT_MS = 2_000

/**
 * Codex resumes a thread only under the provider its state index recorded, and refuses a
 * `model_provider` override that differs. A worker moved here (or back) ran under another host's
 * provider, so its row is set to the one this home's config names. Reads only config.toml.
 */
export function adoptCodexThreadForHome(
  codexHomePath: string,
  threadId: string,
  sqliteHomeEnv: string | null
): boolean {
  let config = ''
  try {
    config = readAgentStateFileSync(join(codexHomePath, 'config.toml'))
  } catch {
    // No config: Codex runs on its default provider.
  }
  const provider = readCodexTopLevelModelProvider(config) ?? CODEX_DEFAULT_PROVIDER
  const stateDbPath = findNewestCodexStateDbPath(
    resolveCodexSqliteHome(codexHomePath, sqliteHomeEnv)
  )
  if (!stateDbPath) {
    return false
  }
  const db = new SyncDatabase(stateDbPath, { fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
  try {
    return (
      db
        .prepare('UPDATE threads SET model_provider = ? WHERE id = ? AND model_provider <> ?')
        .run(provider, threadId, provider).changes !== 0
    )
  } finally {
    db.close()
  }
}
