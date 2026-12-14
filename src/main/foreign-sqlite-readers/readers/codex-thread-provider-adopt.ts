import { readFileSync, renameSync, writeFileSync } from 'node:fs'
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
 * provider, so its row and its rollout are set to the one this home's config names. Reads only
 * config.toml.
 */
export function adoptCodexThreadForHome(
  codexHomePath: string,
  threadId: string,
  sqliteHomeEnv: string | null,
  rolloutPath: string | null
): boolean {
  let config = ''
  try {
    config = readAgentStateFileSync(join(codexHomePath, 'config.toml'))
  } catch {
    // No config: Codex runs on its default provider.
  }
  const provider = readCodexTopLevelModelProvider(config) ?? CODEX_DEFAULT_PROVIDER
  // Codex (re)indexes the thread from its rollout once it sees the file, after this UPDATE.
  const rolloutChanged = rolloutPath ? setRolloutThreadProvider(rolloutPath, provider) : false
  const stateDbPath = findNewestCodexStateDbPath(
    resolveCodexSqliteHome(codexHomePath, sqliteHomeEnv)
  )
  if (!stateDbPath) {
    return rolloutChanged
  }
  const db = new SyncDatabase(stateDbPath, { fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
  try {
    const rowChanged =
      db
        .prepare('UPDATE threads SET model_provider = ? WHERE id = ? AND model_provider <> ?')
        .run(provider, threadId, provider).changes !== 0
    return rowChanged || rolloutChanged
  } finally {
    db.close()
  }
}

/** Rewrites the provider each `thread_settings_applied` event records; true when one differed. */
function setRolloutThreadProvider(rolloutPath: string, provider: string): boolean {
  let changed = false
  const lines = readFileSync(rolloutPath, 'utf8')
    .split('\n')
    .map((line) => {
      const next = lineWithProvider(line, provider)
      changed ||= next !== line
      return next
    })
  if (changed) {
    const temp = `${rolloutPath}.orca-provider`
    writeFileSync(temp, lines.join('\n'), { mode: 0o600 })
    renameSync(temp, rolloutPath)
  }
  return changed
}

function lineWithProvider(line: string, provider: string): string {
  if (!line.includes('"thread_settings_applied"')) {
    return line
  }
  try {
    const record: unknown = JSON.parse(line)
    if (!isObject(record) || record.type !== 'event_msg' || !isObject(record.payload)) {
      return line
    }
    const { payload } = record
    const settings = payload.thread_settings
    if (
      payload.type !== 'thread_settings_applied' ||
      !isObject(settings) ||
      typeof settings.model_provider_id !== 'string' ||
      settings.model_provider_id === provider
    ) {
      return line
    }
    return JSON.stringify({
      ...record,
      payload: { ...payload, thread_settings: { ...settings, model_provider_id: provider } }
    })
  } catch {
    return line
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
