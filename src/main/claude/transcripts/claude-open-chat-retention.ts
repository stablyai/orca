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
 *  open one's is dated back into the period. */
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
    const { cleanupPeriodDays: days = DEFAULT_CLEANUP_PERIOD_DAYS } = await readClaudeSettingsFile(
      join(home, 'settings.json')
    )
    // Claude rejects any other period and then deletes nothing.
    if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) {
      continue
    }
    const projects = join(home, 'projects')
    for (const folder of await readdir(projects).catch(() => [])) {
      await keepWithinPeriod(join(projects, folder), conversations, days * DAY_MS, now)
    }
  }
}

/** Dates the folder's old open conversations to half the period ago. They stay behind each other
 *  and behind any file in recent use, as `claude --continue` opens the newest. */
async function keepWithinPeriod(
  folder: string,
  conversations: ReadonlySet<string>,
  periodMs: number,
  now: number
): Promise<void> {
  const oldBefore = now - (periodMs * 2) / 3
  const names = await readdir(folder).catch(() => [])
  const due: { path: string; mtimeMs: number }[] = []
  for (const name of names) {
    if (conversations.has(name)) {
      const path = join(folder, name)
      const info = await lstat(path).catch(() => null)
      if (info?.isFile() && info.mtimeMs < oldBefore) {
        due.push({ path, mtimeMs: info.mtimeMs })
      }
    }
  }
  if (due.length === 0) {
    return
  }
  let newest = 0
  for (const name of names) {
    if (name.endsWith('.jsonl')) {
      newest = Math.max(newest, (await lstat(join(folder, name)).catch(() => null))?.mtimeMs ?? 0)
    }
  }
  let date = now - periodMs / 2
  if (newest >= oldBefore) {
    date = Math.min(date, newest - 1000)
  }
  for (const { path } of due.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    const info = await lstat(path).catch(() => null)
    // Its chat may have written to it meanwhile.
    if (info?.isFile() && info.mtimeMs < oldBefore) {
      await utimes(path, info.atime, new Date(date)).catch(() => {})
      date -= 1000
    }
  }
}

/** Keeps them with every chat file sweep. */
export function createOpenClaudeConversationEntry(store: OpenChatStore): ChatFileCleanupEntry {
  return {
    name: 'open-claude-conversations',
    removeForChat: async () => undefined,
    listCandidates: async () => {
      await keepOpenClaudeConversations(store)
      return []
    }
  }
}
