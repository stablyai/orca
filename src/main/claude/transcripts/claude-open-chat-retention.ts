import { lstat, lutimes, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import {
  getClaudeObservedConfigDirs,
  getClaudeProfileRouter
} from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ChatFileCleanupEntry } from '../../native-chat/chat-files/chat-file-cleanup'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import {
  claudeManagedPolicyMatches,
  claudeSettingsFileMatches
} from '../configuration/claude-managed-policy-sources'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'

const DEFAULT_CLEANUP_PERIOD_MS = 30 * 24 * 60 * 60_000

const settingsSchema = lazyZodSchema(() => {
  const settings = z.object({
    cleanupPeriodDays: z.unknown().optional(),
    // Claude runs these programs to compute more settings, so their answer is unknown here.
    policyHelper: z.undefined().optional(),
    policyHelpers: z.undefined().optional()
  })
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

/** Whether a config folder's own settings set a period; unreadable ones count as set. */
async function configDirSetsCleanupPeriod(configDir: string): Promise<boolean> {
  const set = await Promise.all(
    ['settings.json', 'settings.local.json', 'remote-settings.json'].map((name) =>
      claudeSettingsFileMatches(join(configDir, name), setsCleanupPeriod).catch(() => true)
    )
  )
  return set.includes(true)
}

function realProjectsDir(configDir: string): Promise<string | null> {
  return realpath(join(configDir, 'projects')).catch(() => null)
}

/** Every local config folder Claude may run with; account folders link to one `projects`. */
async function claudeConfigDirs(chatHomes: Iterable<string>): Promise<string[]> {
  const router = getClaudeProfileRouter()
  const dirs = new Set([
    ...chatHomes,
    defaultClaudeConfigDir({}),
    defaultClaudeConfigDir(router ? { CLAUDE_CONFIG_DIR: router.userConfigDir() } : process.env),
    ...((await router?.accountHomesAsync({ strictErrors: true })) ?? []),
    ...(getClaudeObservedConfigDirs()?.list() ?? [])
  ])
  return [...dirs].filter((dir) => !isWslUncPath(dir))
}

/** Claude deletes every conversation file untouched for 30 days, soon after any session starts,
 *  and spares only its own desktop app's chats. A chat can't resume without its file, so an open
 *  one's is dated back into the period. A period the user or an administrator set is left alone. */
export async function keepOpenClaudeConversations(
  store: OpenChatStore,
  now = Date.now()
): Promise<void> {
  const byHome = openChatConversations(store)
  const byProjects = new Map<string, Set<string>>()
  for (const [home, conversations] of byHome) {
    const projects = await realProjectsDir(home)
    if (projects) {
      byProjects.set(projects, new Set([...(byProjects.get(projects) ?? []), ...conversations]))
    }
  }
  if (
    byProjects.size === 0 ||
    (await claudeManagedPolicyMatches(setsCleanupPeriod).catch(() => true))
  ) {
    return
  }
  for (const configDir of await claudeConfigDirs(byHome.keys())) {
    const projects = await realProjectsDir(configDir)
    if (projects && byProjects.has(projects) && (await configDirSetsCleanupPeriod(configDir))) {
      byProjects.delete(projects)
    }
  }
  for (const [projects, conversations] of byProjects) {
    for (const entry of await readdir(projects, { withFileTypes: true }).catch(() => [])) {
      // A linked folder can lead outside `projects`.
      if (entry.isDirectory()) {
        await keepWithinPeriod(join(projects, entry.name), conversations, now)
      }
    }
  }
}

/** Whether a program started the conversation (`claude -p`); `claude --continue` skips those. */
async function startedByProgram(path: string): Promise<boolean> {
  const file = await open(path).catch(() => null)
  try {
    const head = await file?.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0)
    const text = head?.buffer.toString('utf8', 0, head.bytesRead) ?? ''
    return /"entrypoint":"([^"]*)"/.exec(text)?.[1]?.startsWith('sdk-') ?? false
  } catch {
    return false
  } finally {
    await file?.close()
  }
}

/** Dates the folder's old open conversations to half the period ago, in order and behind the one
 *  `claude --continue` opens: the newest a person started. That one moves along once it is old
 *  too, as staying behind it would leave the open ones unprotected. */
async function keepWithinPeriod(
  folder: string,
  conversations: ReadonlySet<string>,
  now: number
): Promise<void> {
  const oldBefore = now - (DEFAULT_CLEANUP_PERIOD_MS * 2) / 3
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
  const all: typeof due = []
  for (const name of names) {
    const path = join(folder, name)
    const info = name.endsWith('.jsonl') ? await lstat(path).catch(() => null) : null
    if (info?.isFile()) {
      all.push({ path, mtimeMs: info.mtimeMs })
    }
  }
  let date = now - DEFAULT_CLEANUP_PERIOD_MS / 2
  for (const file of all.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    if (await startedByProgram(file.path)) {
      continue
    }
    if (file.mtimeMs >= oldBefore) {
      date = Math.min(date, file.mtimeMs - 1000)
    } else if (!due.some(({ path }) => path === file.path)) {
      due.push(file)
    }
    break
  }
  for (const { path } of due.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    const info = await lstat(path).catch(() => null)
    // Its chat may have written to it meanwhile.
    if (info?.isFile() && info.mtimeMs < oldBefore) {
      await lutimes(path, info.atime, new Date(date)).catch(() => {})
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
