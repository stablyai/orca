import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  ProviderAppChat,
  ProviderAppChatList
} from '../../../shared/ai-vault/contracts/provider-app-chat-types'
import type { CodexAppThreadRow } from '../../foreign-sqlite-readers/codex-thread-states-result'
import { readCodexThreadStatesInWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  readClaudeDesktopSessionRecords,
  type ClaudeDesktopSessionRecord
} from './claude-desktop-session-records'
import { codexStateLocation } from './codex-thread-state'

const WINDOWS_LONG_PATH_PREFIX = '\\\\?\\'

export type ProviderAppChatSources = {
  claudeRecords: () => Promise<ClaudeDesktopSessionRecord[]>
  codexAppThreads: () => Promise<CodexAppThreadRow[]>
}

const DEFAULT_SOURCES: ProviderAppChatSources = {
  claudeRecords: () => readClaudeDesktopSessionRecords(),
  codexAppThreads: () => readCodexAppThreads(process.env.CODEX_HOME || join(homedir(), '.codex'))
}

/** The chats the Claude and Codex apps list, read from their own records; an unreadable app adds none. */
export async function listProviderAppChats(
  sources: ProviderAppChatSources = DEFAULT_SOURCES
): Promise<ProviderAppChatList> {
  const [claudeRecords, codexThreads] = await Promise.all([
    sources.claudeRecords().catch(() => []),
    sources.codexAppThreads().catch(() => [])
  ])
  const chats: ProviderAppChat[] = []
  for (const record of claudeRecords) {
    if (record.chat && !record.providerApp.automation && !record.providerApp.archived) {
      chats.push(record.chat)
    }
  }
  for (const thread of codexThreads) {
    chats.push({
      agent: 'codex',
      sessionId: thread.id,
      appChatId: thread.id,
      parentAppChatId: null,
      title: thread.title,
      folder: thread.cwd.startsWith(WINDOWS_LONG_PATH_PREFIX)
        ? thread.cwd.slice(WINDOWS_LONG_PATH_PREFIX.length)
        : thread.cwd,
      updatedAt: thread.updatedAtMs,
      pinned: thread.pinned
    })
  }
  return { chats }
}

async function readCodexAppThreads(codexHome: string): Promise<CodexAppThreadRow[]> {
  const location = await codexStateLocation(codexHome)
  if (!location) {
    return []
  }
  const read = await readCodexThreadStatesInWorker({ ...location, threadIds: [], appThreads: true })
  return read.ok ? (read.appThreads ?? []) : []
}
