import { lstat, readdir, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { ChatFileCleanupEntry } from '../../native-chat/chat-files/chat-file-cleanup'
import { readClaudeSettingsFile } from '../../rate-limits/providers/claude/claude-settings-proxy'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import { claudeManagedSettingsFile } from '../configuration/claude-managed-settings-file'

const DAY_MS = 24 * 60 * 60_000
const DEFAULT_CLEANUP_PERIOD_DAYS = 30

type OpenChatStore = Pick<
  AgentSessionRecordStore,
  'getRecord' | 'listBackgroundSessionIds' | 'listVisibleSessionIds'
>

/** The conversation files open Claude chats resume from, by the config folder holding them. */
function openChatConversations(store: OpenChatStore): Map<string, Set<string>> {
  const byHome = new Map<string, Set<string>>()
  for (const id of [...store.listVisibleSessionIds(), ...store.listBackgroundSessionIds()]) {
    const record = store.getRecord(id)
    if (
      record?.provider !== 'claude' ||
      record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      record.location.wslDistro !== null
    ) {
      continue
    }
    const { head } = activeProviderContext(record)
    for (const accountHome of [record.accountHome, record.launchedAccount?.accountHome ?? null]) {
      const home = agentSessionAccountHomePath(accountHome)
      if (head && home && !isWslUncPath(home)) {
        byHome.set(home, (byHome.get(home) ?? new Set()).add(`${head.handle.nativeId}.jsonl`))
      }
    }
  }
  return byHome
}

/** Claude deletes every conversation file untouched for `cleanupPeriodDays`, soon after any session
 *  starts, and spares only its own desktop app's chats. A chat can't resume without its file, so an
 *  open one's is dated back into the period. Never to now: `claude --continue` opens the newest. */
export async function keepOpenClaudeConversations(
  store: OpenChatStore,
  now = Date.now()
): Promise<void> {
  // An administrator's period is policy, for Claude's own desktop app too.
  const managed = await readClaudeSettingsFile(claudeManagedSettingsFile())
  if (managed.cleanupPeriodDays !== undefined) {
    return
  }
  for (const [home, conversations] of openChatConversations(store)) {
    const { cleanupPeriodDays: days } = await readClaudeSettingsFile(join(home, 'settings.json'))
    const periodMs = (typeof days === 'number' ? days : DEFAULT_CLEANUP_PERIOD_DAYS) * DAY_MS
    const projects = join(home, 'projects')
    for (const folder of await readdir(projects).catch(() => [])) {
      for (const name of await readdir(join(projects, folder)).catch(() => [])) {
        if (conversations.has(name)) {
          await keepWithinPeriod(join(projects, folder, name), periodMs, now).catch(() => {})
        }
      }
    }
  }
}

async function keepWithinPeriod(path: string, periodMs: number, now: number): Promise<void> {
  const info = await lstat(path)
  if (info.isFile() && now - info.mtimeMs > (periodMs * 2) / 3) {
    await utimes(path, info.atime, new Date(now - periodMs / 2))
  }
}

/** Keeps them with every chat file sweep, and once right away: the sweep first runs after two
 *  minutes, while Claude deletes 5 s after a chat starts. */
export function createOpenClaudeConversationEntry(store: OpenChatStore): ChatFileCleanupEntry {
  keepOpenClaudeConversations(store).catch(() => {})
  return {
    name: 'open-claude-conversations',
    removeForChat: async () => undefined,
    listCandidates: async () => {
      await keepOpenClaudeConversations(store)
      return []
    }
  }
}
