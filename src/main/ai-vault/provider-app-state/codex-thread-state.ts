import { basename, dirname } from 'node:path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isBackfillDistroBlocked } from '../../codex/history/index/codex-backfill-wsl-gate'
import type { AiVaultSessionProviderApp } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  CodexThreadStatesQuery,
  CodexThreadStatesRead
} from '../../foreign-sqlite-readers/codex-thread-states-result'
import { readCodexThreadStatesInWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'

const SESSION_DIRS = new Set(['sessions', 'archived_sessions'])
const AUTOMATION_CACHE_MAX_HOMES = 16

// A thread's source never changes, so later reads ask the worker only for new ids and archived ones.
type AutomationCache = { dbPath: string | undefined; automation: Map<string, boolean> }
const automationByHome = new Map<string, AutomationCache>()

/** The Codex home a rollout lives under, live or archived. */
export function codexHomeOfRollout(rolloutPath: string): string | null {
  let dir = dirname(rolloutPath)
  while (dir && dirname(dir) !== dir) {
    if (SESSION_DIRS.has(basename(dir))) {
      return dirname(dir)
    }
    dir = dirname(dir)
  }
  return null
}

/** Where the worker finds a home's state database; null while its WSL distro is stopped, as a read would start it. */
export async function codexStateLocation(
  codexHome: string
): Promise<Pick<CodexThreadStatesQuery, 'codexHome' | 'sqliteHomeEnv'> | null> {
  const wsl = parseWslUncPath(codexHome) !== null
  if (wsl && (await isBackfillDistroBlocked(codexHome))) {
    return null
  }
  // Host CODEX_SQLITE_HOME is not forwarded into WSL guests.
  return { codexHome, sqliteHomeEnv: wsl ? null : (process.env.CODEX_SQLITE_HOME ?? null) }
}

/** Thread id -> Codex's view of it, for the ids asked; empty when the database is unreadable. */
export async function readCodexThreadStates(
  codexHome: string,
  threadIds: readonly string[],
  readInWorker: (query: CodexThreadStatesQuery) => Promise<CodexThreadStatesRead> = (query) =>
    readCodexThreadStatesInWorker(query)
): Promise<Map<string, AiVaultSessionProviderApp>> {
  const states = new Map<string, AiVaultSessionProviderApp>()
  const location = threadIds.length === 0 ? null : await codexStateLocation(codexHome)
  if (!location) {
    return states
  }
  const cache = automationCacheFor(codexHome)
  let read = await readInWorker({
    ...location,
    threadIds: threadIds.filter((id) => !cache.automation.has(id))
  })
  // sqlite_home or CODEX_SQLITE_HOME moved: earlier answers describe another database.
  if (read.ok && cache.dbPath !== undefined && read.dbPath !== cache.dbPath) {
    cache.automation.clear()
    read = await readInWorker({ ...location, threadIds: [...threadIds] })
  }
  if (!read.ok) {
    return states
  }
  cache.dbPath = read.dbPath
  const automation = cache.automation
  for (const [id, isAutomation] of read.automation) {
    automation.set(id, isAutomation)
  }
  const archived = new Set(read.archived)
  for (const id of threadIds) {
    const isAutomation = automation.get(id)
    if (isAutomation !== undefined) {
      states.set(id, { automation: isAutomation, archived: archived.has(id) })
    }
  }
  return states
}

function automationCacheFor(codexHome: string): AutomationCache {
  let cache = automationByHome.get(codexHome)
  if (!cache) {
    if (automationByHome.size >= AUTOMATION_CACHE_MAX_HOMES) {
      automationByHome.clear()
    }
    cache = { dbPath: undefined, automation: new Map() }
    automationByHome.set(codexHome, cache)
  }
  return cache
}
