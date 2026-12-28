import { lstat, readdir, readFile, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import type { ChatFileCleanupEntry } from '../../native-chat/chat-files/chat-file-cleanup'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  claudeManagedSettingsDir,
  claudeManagedSettingsFile
} from '../configuration/claude-managed-settings-file'
import { MAX_CLAUDE_POLICY_BYTES } from '../configuration/claude-os-policy-settings'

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

async function readCleanupPeriod(file: string): Promise<unknown> {
  const info = await stat(file)
  if (!info.isFile() || info.size > MAX_CLAUDE_POLICY_BYTES) {
    throw new Error('Unreadable Claude settings')
  }
  const settings = parseJsonWithoutByteOrderMark(await readFile(file, 'utf8'))
  if (!isPlainRecord(settings)) {
    throw new Error('Invalid Claude settings')
  }
  return settings.cleanupPeriodDays
}

function ignoreMissing(error: unknown): undefined {
  if (!isENOENT(error)) {
    throw error
  }
}

async function hasManagedCleanupPeriod(): Promise<boolean> {
  if ((await readCleanupPeriod(claudeManagedSettingsFile()).catch(ignoreMissing)) !== undefined) {
    return true
  }
  const dir = join(claudeManagedSettingsDir(), 'managed-settings.d')
  for (const name of (await readdir(dir).catch(ignoreMissing)) ?? []) {
    if (
      !name.startsWith('.') &&
      name.endsWith('.json') &&
      (await readCleanupPeriod(join(dir, name))) !== undefined
    ) {
      return true
    }
  }
  return false
}

/** Claude deletes every conversation file untouched for `cleanupPeriodDays`, soon after any session
 *  starts, and spares only its own desktop app's chats. A chat can't resume without its file, so an
 *  open one's is dated back into the period. Never to now: `claude --continue` opens the newest. */
export async function keepOpenClaudeConversations(
  store: OpenChatStore,
  now = Date.now()
): Promise<void> {
  // Never extend retention if an administrator chose the period or we can't verify the policy.
  if (await hasManagedCleanupPeriod().catch(() => true)) {
    return
  }
  for (const [home, conversations] of openChatConversations(store)) {
    const days = await readCleanupPeriod(join(home, 'settings.json')).catch(() => undefined)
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
