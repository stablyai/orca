import { lstat, readdir, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import type { ChatFileCleanupEntry } from '../../native-chat/chat-files/chat-file-cleanup'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  claudeManagedPolicyMatches,
  claudeSettingsFileMatches,
  readClaudeSettingsText
} from '../configuration/claude-managed-policy-sources'

const DAY_MS = 24 * 60 * 60_000
const DEFAULT_CLEANUP_PERIOD_DAYS = 30

const settingsSchema = lazyZodSchema(() => {
  const settings = z.object({ cleanupPeriodDays: z.unknown().optional() })
  // Server-managed settings nest under `settings`, macOS profiles under `Settings`.
  return settings.extend({ settings: settings.optional(), Settings: settings.optional() })
})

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

function setsCleanupPeriod(json: string): boolean {
  const parsed = settingsSchema.parse(parseJsonWithoutByteOrderMark(json))
  return [parsed, parsed.settings, parsed.Settings].some(
    (part) => part?.cleanupPeriodDays !== undefined
  )
}

async function userCleanupPeriod(home: string): Promise<unknown> {
  const text = await readClaudeSettingsText(join(home, 'settings.json'))
  const { cleanupPeriodDays = DEFAULT_CLEANUP_PERIOD_DAYS } = settingsSchema.parse(
    parseJsonWithoutByteOrderMark(text ?? '{}')
  )
  return cleanupPeriodDays
}

/** Claude deletes every conversation file untouched for `cleanupPeriodDays`, soon after any session
 *  starts, and spares only its own desktop app's chats. A chat can't resume without its file, so an
 *  open one's is dated back into the period. */
export async function keepOpenClaudeConversations(
  store: OpenChatStore,
  now = Date.now()
): Promise<void> {
  // An administrator's period is policy, for Claude's own desktop app too; unreadable counts as set.
  if (await claudeManagedPolicyMatches(setsCleanupPeriod).catch(() => true)) {
    return
  }
  for (const [home, conversations] of openChatConversations(store)) {
    const serverManaged = join(home, 'remote-settings.json')
    if (await claudeSettingsFileMatches(serverManaged, setsCleanupPeriod).catch(() => true)) {
      continue
    }
    const days = await userCleanupPeriod(home).catch(() => DEFAULT_CLEANUP_PERIOD_DAYS)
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

/** Dates the folder's old open conversations to half the period ago. They stay in order, and
 *  behind the newest file while that is within two thirds of the period, as `claude --continue`
 *  opens the newest. */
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
