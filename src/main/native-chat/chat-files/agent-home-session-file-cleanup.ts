// Sweeps Orca-written per-chat session files inside agent homes (`<home>/orca-sessions/`),
// driven by SHARED_TOOL_PROCESS_SESSION_FILES. Only files proven to be Orca's and whose token
// is no longer live or kept are removed; everything else in the agent home is untouched.

import { constants, type Dirent } from 'node:fs'
import { lstat, open, readdir, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_SESSION_FILES,
  SHARED_TOOL_PROCESS_SESSION_ID_PATTERN
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { antigravityOrcaHomeFolder } from '../../antigravity/antigravity-agy-orca-home'
import { resolveDefaultHermesHome } from '../../hermes/hermes-default-home'
import { inSessionFileTurn } from '../../hermes/hermes-session-file-queue'
import type {
  ChatFileCleanupCandidate,
  ChatFileCleanupEntry,
  ChatFileCleanupRecord
} from './chat-file-cleanup'

const SESSION_FILE_NAME_RE = new RegExp(
  `^${SHARED_TOOL_PROCESS_SESSION_ID_PATTERN}\\.json(?:\\.[0-9a-f]{12}\\.tmp)?$`
)
const STAGED_TMP_SUFFIX_RE = /\.[0-9a-f]{12}\.tmp$/
const MAX_SESSION_FILE_BYTES = 64 * 1024
const CLOSED_BOT_MARK_MS = 7 * 86_400_000
const MAX_CANDIDATES_PER_SWEEP = 200
const YIELD_EVERY = 32
const OPEN_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

export type AgentHomeSessionFileCleanupDeps = {
  stateDirectory: string
  listRecords: () => readonly ChatFileCleanupRecord[] | null
  isTokenLive: (token: string) => boolean
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  now?: () => number
}

const normalizePath = (p: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)

function uniquePaths(paths: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>()
  return paths.filter((p) => {
    const key = normalizePath(p, platform)
    return seen.has(key) ? false : (seen.add(key), true)
  })
}

async function listRealDir(dir: string): Promise<Dirent[] | null> {
  try {
    const st = await lstat(dir)
    return st.isSymbolicLink() || !st.isDirectory()
      ? null
      : await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function removeEmptyRealDir(dir: string): Promise<boolean> {
  try {
    const st = await lstat(dir)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return false
    }
    await rmdir(dir)
    return true
  } catch {
    return false
  }
}

async function readRegularFileBounded(
  filePath: string
): Promise<{ text: string; mtimeMs: number } | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    const pre = await lstat(filePath)
    if (
      pre.isSymbolicLink() ||
      !pre.isFile() ||
      pre.size <= 0 ||
      pre.size >= MAX_SESSION_FILE_BYTES
    ) {
      return null
    }
    handle = await open(filePath, OPEN_NOFOLLOW)
    const st = await handle.stat()
    if (!st.isFile() || st.size <= 0 || st.size >= MAX_SESSION_FILE_BYTES) {
      return null
    }
    const buf = Buffer.allocUnsafe(MAX_SESSION_FILE_BYTES)
    let offset = 0
    while (offset < MAX_SESSION_FILE_BYTES) {
      const { bytesRead } = await handle.read(buf, offset, MAX_SESSION_FILE_BYTES - offset, offset)
      if (bytesRead === 0) {
        break
      }
      offset += bytesRead
    }
    return offset === 0 || offset >= MAX_SESSION_FILE_BYTES
      ? null
      : { text: buf.subarray(0, offset).toString('utf-8'), mtimeMs: st.mtimeMs }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

function parseOrcaSessionObject(text: string): Record<string, string | null> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const entries = Object.entries(parsed)
  if (
    entries.length === 0 ||
    entries.some(
      ([k, v]) =>
        (k !== SHARED_TOOL_PROCESS_BOT_FIELD && !k.startsWith('ORCA_')) ||
        (typeof v !== 'string' && v !== null)
    )
  ) {
    return null
  }
  return parsed as Record<string, string | null>
}

async function isRemovableOrcaSessionFile(
  filePath: string,
  stateDirectory: string,
  platform: NodeJS.Platform,
  isTokenLive: (token: string) => boolean,
  nowMs: number
): Promise<boolean> {
  const file = await readRegularFileBounded(filePath)
  const record = file ? parseOrcaSessionObject(file.text) : null
  if (!file || !record) {
    return false
  }
  const keys = Object.keys(record)
  // A closed bot chat's token-free stub (`{"orcaBot":"1"}`) keeps its 7-day refusal window.
  if (keys.length === 1 && record[SHARED_TOOL_PROCESS_BOT_FIELD] === '1') {
    return nowMs - file.mtimeMs >= CLOSED_BOT_MARK_MS
  }
  const fileUserData = record.ORCA_USER_DATA_PATH
  const rawToken = record[ORCA_AGENT_SESSION_TOOL_TOKEN_ENV]
  return (
    typeof fileUserData === 'string' &&
    fileUserData.trim().length > 0 &&
    isAbsolute(fileUserData) &&
    normalizePath(fileUserData, platform) === normalizePath(stateDirectory, platform) &&
    typeof rawToken === 'string' &&
    rawToken.trim().length > 0 &&
    !isTokenLive(rawToken.trim())
  )
}

async function collectProviderHomes(
  place: (typeof SHARED_TOOL_PROCESS_SESSION_FILES)[number],
  records: readonly ChatFileCleanupRecord[],
  homeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Promise<string[]> {
  const rawHomes: string[] = [
    place.provider === 'hermes'
      ? resolveDefaultHermesHome({ homeDir, env, platform })
      : join(homeDir, ...place.defaultHome.split('/')),
    ...(env[place.homeEnv]?.trim() ? [env[place.homeEnv]!.trim()] : [])
  ]
  for (const record of records) {
    if (record.provider !== place.provider || record.location?.wslDistro != null) {
      continue
    }
    for (const home of [record.accountHome, record.launchedAccount?.accountHome]) {
      const trimmed = home && isLegacyAgentSessionAccountHome(home) ? home.path.trim() : ''
      if (!trimmed || !home || !isLegacyAgentSessionAccountHome(home)) {
        continue
      }
      if (home.variable === place.homeEnv) {
        rawHomes.push(trimmed)
      } else if (
        place.provider === 'antigravity' &&
        home.variable === 'GEMINI_HOME' &&
        antigravityOrcaHomeFolder(home) !== null
      ) {
        rawHomes.push(join(trimmed, ANTIGRAVITY_ACP_HOME))
      }
    }
  }
  if (place.provider === 'hermes') {
    for (const root of uniquePaths(rawHomes, platform)) {
      const profileDirents = await listRealDir(join(root, 'profiles')).catch(() => null)
      for (const entry of profileDirents ?? []) {
        if (entry.isDirectory()) {
          rawHomes.push(join(root, 'profiles', entry.name))
        }
      }
    }
  }
  return uniquePaths(rawHomes, platform)
}

export function createAgentHomeSessionFileEntry(
  deps: AgentHomeSessionFileCleanupDeps
): ChatFileCleanupEntry {
  const homeDir = deps.homeDir ?? homedir()
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? Date.now
  const checkRemovable = (filePath: string, atMs: number) =>
    isRemovableOrcaSessionFile(filePath, deps.stateDirectory, platform, deps.isTokenLive, atMs)

  return {
    name: 'agent-home-sessions',
    // Session files are owned by token liveness, not chat record lifetime.
    removeForChat: async () => undefined,
    listCandidates: async () => {
      const records = deps.listRecords()
      if (!records) {
        return []
      }
      const nowMs = now()
      const candidates: ChatFileCleanupCandidate[] = []
      let visited = 0

      for (const place of SHARED_TOOL_PROCESS_SESSION_FILES) {
        const homes = await collectProviderHomes(place, records, homeDir, env, platform)
        for (const home of homes) {
          if (candidates.length >= MAX_CANDIDATES_PER_SWEEP) {
            return candidates
          }
          const dir = join(home, place.dir)
          const dirents = await listRealDir(dir)
          if (!dirents) {
            continue
          }
          if (dirents.length === 0) {
            if (place.provider === 'antigravity') {
              candidates.push({ path: dir, remove: () => removeEmptyRealDir(dir) })
            }
            continue
          }
          for (const entry of dirents) {
            if (candidates.length >= MAX_CANDIDATES_PER_SWEEP) {
              return candidates
            }
            if (++visited % YIELD_EVERY === 0) {
              await yieldToEventLoop()
            }
            if (!entry.isFile() || !SESSION_FILE_NAME_RE.test(entry.name)) {
              continue
            }
            const filePath = join(dir, entry.name)
            if (!(await checkRemovable(filePath, nowMs))) {
              continue
            }
            const removeFile = async (): Promise<boolean> => {
              if (!(await checkRemovable(filePath, now()))) {
                return false
              }
              try {
                await unlink(filePath)
              } catch (error) {
                if (isDefinitiveAbsence(error)) {
                  return false
                }
                throw error
              }
              if (place.provider === 'antigravity') {
                await removeEmptyRealDir(dir)
              }
              return true
            }
            candidates.push({
              path: filePath,
              remove:
                place.provider === 'hermes'
                  ? async () => {
                      let removed = false
                      await inSessionFileTurn(
                        filePath.replace(STAGED_TMP_SUFFIX_RE, ''),
                        async () => {
                          removed = await removeFile()
                        }
                      )
                      return removed
                    }
                  : removeFile
            })
          }
        }
      }
      return candidates
    }
  }
}
