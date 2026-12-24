import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AiVaultSessionProviderApp } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { ProviderAppChat } from '../../../shared/ai-vault/contracts/provider-app-chat-types'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

const RECORD_FILE = /^local_[0-9a-f-]+\.json$/i
const READ_CONCURRENCY = 16

export type ClaudeDesktopSessionRecord = {
  cliSessionId: string
  providerApp: AiVaultSessionProviderApp
  /** Null when the record lacks what the app's sidebar row shows. */
  chat: ProviderAppChat | null
}

type CachedRecord = {
  signature: string
  state: ClaudeDesktopSessionRecord | null
}

const recordCache = new Map<string, CachedRecord>()

/** Where the Claude desktop app keeps one JSON record per Code session it ran. */
export function claudeDesktopSessionRecordsDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir()
): string {
  const appData =
    platform === 'win32'
      ? (env.APPDATA ?? join(home, 'AppData', 'Roaming'))
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : (env.XDG_CONFIG_HOME ?? join(home, '.config'))
  return join(appData, 'Claude', 'claude-code-sessions')
}

/** Parses one record; null when it is not a Code session record this reader understands. */
export function parseClaudeDesktopSessionRecord(text: string): ClaudeDesktopSessionRecord | null {
  let record: unknown
  try {
    record = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(record)) {
    return null
  }
  const fields = record
  const cliSessionId = fields.cliSessionId
  if (typeof cliSessionId !== 'string' || cliSessionId.length === 0) {
    return null
  }
  return {
    cliSessionId,
    providerApp: {
      automation: typeof fields.scheduledTaskId === 'string' && fields.scheduledTaskId.length > 0,
      archived: fields.isArchived === true
    },
    chat: claudeAppChat(fields, cliSessionId)
  }
}

function claudeAppChat(
  fields: Record<string, unknown>,
  cliSessionId: string
): ProviderAppChat | null {
  const folderPlace = isRecord(fields.folderPlace) ? fields.folderPlace : null
  // Worktree chats keep their worktree in `cwd`; the app files them under the folder they came from.
  const folder = [fields.originCwd, folderPlace?.cwd, fields.cwd].find(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  const appChatId = fields.sessionId
  if (!folder || typeof appChatId !== 'string') {
    return null
  }
  const parent = isRecord(fields.spawnedFrom) ? fields.spawnedFrom.sessionId : null
  return {
    agent: 'claude',
    sessionId: cliSessionId,
    appChatId,
    parentAppChatId: typeof parent === 'string' ? parent : null,
    title:
      typeof fields.title === 'string' && fields.title.trim() ? fields.title.trim() : 'Untitled',
    folder,
    updatedAt: typeof fields.lastActivityAt === 'number' ? fields.lastActivityAt : 0,
    pinned: fields.isStarred === true
  }
}

/** Claude transcript session id -> the desktop app's view of it. Re-reads only changed records. */
export async function readClaudeDesktopSessionStates(
  rootDir = claudeDesktopSessionRecordsDir()
): Promise<Map<string, AiVaultSessionProviderApp>> {
  const states = new Map<string, AiVaultSessionProviderApp>()
  for (const record of await readClaudeDesktopSessionRecords(rootDir)) {
    states.set(record.cliSessionId, record.providerApp)
  }
  return states
}

/** Every Code session record the desktop app keeps. Re-reads only changed records. */
export async function readClaudeDesktopSessionRecords(
  rootDir = claudeDesktopSessionRecordsDir()
): Promise<ClaudeDesktopSessionRecord[]> {
  const files = await listRecordFiles(rootDir)
  const seen = new Set(files)
  for (const path of recordCache.keys()) {
    if (path.startsWith(rootDir) && !seen.has(path)) {
      recordCache.delete(path)
    }
  }
  const records = await mapWithConcurrency(files, READ_CONCURRENCY, readRecord)
  return records.filter((record): record is ClaudeDesktopSessionRecord => record !== null)
}

async function listRecordFiles(rootDir: string): Promise<string[]> {
  const files: string[] = []
  for (const account of await readDirNames(rootDir)) {
    for (const org of await readDirNames(join(rootDir, account))) {
      const orgDir = join(rootDir, account, org)
      const entries = await readdir(orgDir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.isFile() && RECORD_FILE.test(entry.name)) {
          files.push(join(orgDir, entry.name))
        }
      }
    }
  }
  return files
}

async function readDirNames(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

async function readRecord(path: string): Promise<CachedRecord['state']> {
  try {
    const info = await stat(path)
    const signature = `${info.size}:${info.mtimeMs}`
    const cached = recordCache.get(path)
    if (cached?.signature === signature) {
      return cached.state
    }
    const state = parseClaudeDesktopSessionRecord(await readFile(path, 'utf8'))
    recordCache.set(path, { signature, state })
    return state
  } catch {
    return null
  }
}
