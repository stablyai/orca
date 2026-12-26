import { statSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { parseCodexRolloutThreadId } from '../../codex/history/rollouts/codex-rollout-thread-id'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  NodeFileNotRegularError,
  readNodeFileSyncWithinLimit
} from '../../../shared/file-content/node-bounded-file-reader'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../codex/configuration/agent-state-file-reader'
import {
  hasCodexSqliteHomeConfig,
  readCodexConfiguredSqliteHome
} from '../../codex/configuration/toml/config-toml-shared-sqlite-home'
import {
  canonicalCodexGoneRunThreadId,
  extractCodexDatedPlainRolloutSuffix,
  localCodexGoneRunPath,
  physicalLocalCodexGoneRunPath,
  resolveLocalCodexGoneRunPath,
  isUnsupportedCodexGoneRunPath
} from '../../codex/structured/threads/codex-gone-run-rollout'
import SyncDatabase from '../../sqlite/sync-database'
import { isSqliteCorruption } from '../../sqlite/sqlite-read-failure'
import type {
  CodexGoneRunRolloutQuery,
  CodexGoneRunRolloutRead
} from '../foreign-sqlite-reader-protocol'

async function readConfig(home: string): Promise<string> {
  try {
    const file = await physicalLocalCodexGoneRunPath(join(home, 'config.toml'))
    return readNodeFileSyncWithinLimit(file, MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    }).buffer.toString('utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return ''
    }
    throw error
  }
}

export async function readCodexGoneRunRollout(
  input: CodexGoneRunRolloutQuery
): Promise<CodexGoneRunRolloutRead> {
  const threadId = canonicalCodexGoneRunThreadId(input.threadId)
  const localHome = localCodexGoneRunPath(input.codexHomePath)
  if (!localHome || !threadId) {
    return { status: 'unsupported' }
  }
  try {
    const home = await physicalLocalCodexGoneRunPath(localHome)
    const config = await readConfig(home)
    const configured = readCodexConfiguredSqliteHome(config, { strict: true })
    const env = input.sqliteHomeEnv?.trim()
    if (!configured && (hasCodexSqliteHomeConfig(config) || (env && !localCodexGoneRunPath(env)))) {
      return { status: 'unsupported' }
    }
    const dbHome = configured ? resolveLocalCodexGoneRunPath(localHome, configured) : env || home
    const directory = await physicalLocalCodexGoneRunPath(dbHome)
    if (!statSync(directory).isDirectory()) {
      return { status: 'unsupported' }
    }
    const dbPath = await physicalLocalCodexGoneRunPath(join(directory, 'state_5.sqlite'))
    if (!statSync(dbPath).isFile()) {
      return { status: 'unsupported' }
    }
    return readIndexedRollout(dbPath, threadId, input.includeArchived ? localHome : undefined)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { status: 'absent' }
    }
    if (
      isUnsupportedCodexGoneRunPath(error) ||
      error instanceof NodeFileNotRegularError ||
      isSqliteCorruption(error)
    ) {
      return { status: 'unsupported' }
    }
    return { status: 'unavailable' }
  }
}

// Only history export can select an archive. Never follow a path supplied by the index.
function archivedRolloutSuffix(raw: unknown, threadId: string, home: string) {
  const path = localCodexGoneRunPath(raw)
  if (
    !path ||
    path.length > 4096 ||
    path.split(/[\\/]/).includes('..') ||
    relative(join(home, 'archived_sessions'), dirname(path)) !== ''
  ) {
    return
  }
  const name = basename(path)
  if (Buffer.byteLength(name) <= 255 && parseCodexRolloutThreadId(name)?.threadId === threadId) {
    return `archived_sessions/${name}`
  }
  return undefined
}

function readIndexedRollout(
  dbPath: string,
  threadId: string,
  archiveHome?: string
): CodexGoneRunRolloutRead {
  const db = new SyncDatabase(dbPath, { foreignReadOnly: true, fileMustExist: true, timeout: 250 })
  try {
    const columns = db.prepare('PRAGMA table_info(threads)').all()
    const key = columns.filter(({ pk }) => Number(pk) > 0)
    if (
      key.length !== 1 ||
      key[0].name !== 'id' ||
      key[0].pk !== 1 ||
      !columns.some(({ name }) => name === 'rollout_path')
    ) {
      return { status: 'unsupported' }
    }
    const sql = 'SELECT rollout_path FROM threads WHERE id = ? LIMIT 1'
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('')
    if (plan.length !== 1 || !/^SEARCH threads USING .+ \(id=\?\)$/.test(String(plan[0].detail))) {
      return { status: 'unsupported' }
    }
    const row = db.prepare(sql).get(threadId)
    if (!row) {
      return { status: 'absent' }
    }
    const suffix =
      extractCodexDatedPlainRolloutSuffix(row.rollout_path, threadId) ??
      (archiveHome && archivedRolloutSuffix(row.rollout_path, threadId, archiveHome))
    return suffix ? { status: 'found', suffix } : { status: 'unsupported' }
  } finally {
    db.close()
  }
}
