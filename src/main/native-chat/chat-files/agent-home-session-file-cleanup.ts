// Sweeps Orca-written per-chat session files inside agent homes (`<home>/orca-sessions/`),
// driven by SHARED_TOOL_PROCESS_SESSION_FILES. Only files proven to be Orca's and whose token
// is no longer live or kept are removed; everything else in the agent home is untouched.

import type { Dirent } from 'node:fs'
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  SHARED_TOOL_PROCESS_SESSION_FILES,
  SHARED_TOOL_PROCESS_SESSION_ID_PATTERN
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { antigravityOrcaHomeFolder } from '../../antigravity/antigravity-agy-orca-home'
import { inSessionFileTurn } from '../../hermes/hermes-session-file-queue'
import {
  isRemovableOrcaSessionFile,
  normalizeHomePath,
  sessionFileStillMatchesIdentity,
  type SessionFileIdentity
} from './agent-home-session-file-ownership'
import type {
  ChatFileCleanupCandidate,
  ChatFileCleanupEntry,
  ChatFileCleanupRecord
} from './chat-file-cleanup'

const SESSION_FILE_NAME_RE = new RegExp(
  `^${SHARED_TOOL_PROCESS_SESSION_ID_PATTERN}\\.json(?:\\.[0-9a-f]{12}\\.tmp)?$`
)
const STAGED_TMP_SUFFIX_RE = /\.[0-9a-f]{12}\.tmp$/
const MAX_CANDIDATES_PER_SWEEP = 200
const MAX_FILES_INSPECTED_PER_SWEEP = 1000
const YIELD_EVERY = 32

export type AgentHomeSessionFileCleanupDeps = {
  stateDirectory: string
  listRecords: () => readonly ChatFileCleanupRecord[] | null
  isTokenLive: (token: string) => boolean
  isCallerSetReady?: () => Promise<boolean>
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  now?: () => number
}

function uniquePaths(paths: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>()
  return paths.filter((p) => {
    const key = normalizeHomePath(p, platform)
    return seen.has(key) ? false : (seen.add(key), true)
  })
}

async function isRealDir(dir: string): Promise<boolean> {
  try {
    const st = await lstat(dir)
    return !st.isSymbolicLink() && st.isDirectory()
  } catch {
    return false
  }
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
    return st.isSymbolicLink() || !st.isDirectory() ? false : (await rmdir(dir), true)
  } catch {
    return false
  }
}

async function collectProviderHomes(
  place: (typeof SHARED_TOOL_PROCESS_SESSION_FILES)[number],
  records: readonly ChatFileCleanupRecord[],
  homeDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): Promise<string[]> {
  const explicit = env[place.homeEnv]?.trim()
  const localAppData = platform === 'win32' ? env.LOCALAPPDATA?.trim() : undefined
  const winHermes =
    place.provider === 'hermes' &&
    localAppData &&
    !localAppData.includes('\0') &&
    isAbsolute(localAppData)
      ? [join(resolve(localAppData), 'hermes')]
      : []
  const rawHomes = [join(homeDir, ...place.defaultHome.split('/')), ...winHermes]
  if (explicit && isAbsolute(explicit)) {
    rawHomes.push(explicit)
  }
  for (const record of records) {
    if (record.provider !== place.provider || record.location?.wslDistro != null) {
      continue
    }
    if (record.location && record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    for (const home of [record.accountHome, record.launchedAccount?.accountHome]) {
      const trimmed = home && isLegacyAgentSessionAccountHome(home) ? home.path.trim() : ''
      if (!trimmed || !isAbsolute(trimmed) || !home || !isLegacyAgentSessionAccountHome(home)) {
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
      if (!(await isRealDir(root))) {
        continue
      }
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
  const checkRemovable = (
    filePath: string,
    atMs: number,
    identityOut?: { identity: SessionFileIdentity | null }
  ) =>
    isRemovableOrcaSessionFile(
      filePath,
      deps.stateDirectory,
      platform,
      deps.isTokenLive,
      atMs,
      identityOut
    )
  const limitReached = (candidates: readonly ChatFileCleanupCandidate[], inspected: number) =>
    candidates.length >= MAX_CANDIDATES_PER_SWEEP || inspected >= MAX_FILES_INSPECTED_PER_SWEEP

  const makeRemover = (provider: string, dir: string, filePath: string) => {
    const removeFile = async (): Promise<boolean> => {
      const identityOut: { identity: SessionFileIdentity | null; handle?: unknown } = {
        identity: null
      }
      try {
        if (!(await checkRemovable(filePath, now(), identityOut))) {
          return false
        }
        // Keep the classified handle open through the re-check and unlink: while it lives
        // the inode cannot be reused, so refuse if the path now names a different file.
        if (
          identityOut.identity &&
          !(await sessionFileStillMatchesIdentity(filePath, identityOut.identity))
        ) {
          return false
        }
        const removed = await unlink(filePath).then(
          () => true,
          (e: unknown) => (isDefinitiveAbsence(e) ? false : Promise.reject(e))
        )
        if (removed && provider === 'antigravity') {
          await removeEmptyRealDir(dir)
        }
        return removed
      } finally {
        const handle = identityOut.handle as { close?: () => Promise<void> } | undefined
        await handle?.close?.().catch(() => undefined)
      }
    }
    return provider !== 'hermes'
      ? removeFile
      : async () => {
          let removed = false
          await inSessionFileTurn(filePath.replace(STAGED_TMP_SUFFIX_RE, ''), async () => {
            removed = await removeFile()
          })
          return removed
        }
  }

  let homeOffset = 0
  const dirCursors = new Map<string, number>()
  return {
    name: 'agent-home-sessions',
    // Session files are owned by token liveness, not chat record lifetime.
    removeForChat: async () => undefined,
    listCandidates: async (isStopped = () => false) => {
      const records = deps.listRecords()
      if (!records || isStopped() || (deps.isCallerSetReady && !(await deps.isCallerSetReady()))) {
        return []
      }
      const nowMs = now()
      const candidates: ChatFileCleanupCandidate[] = []
      const targets: { provider: string; dir: string; home: string; key: string }[] = []
      for (const place of SHARED_TOOL_PROCESS_SESSION_FILES) {
        for (const home of await collectProviderHomes(place, records, homeDir, env, platform)) {
          const dir = join(home, place.dir)
          targets.push({
            provider: place.provider,
            home,
            dir,
            key: normalizeHomePath(dir, platform)
          })
        }
      }
      const activeKeys = new Set(targets.map((t) => t.key))
      for (const key of dirCursors.keys()) {
        if (!activeKeys.has(key)) {
          dirCursors.delete(key)
        }
      }
      if (targets.length === 0) {
        return []
      }
      const start = homeOffset % targets.length
      homeOffset = (start + 1) % targets.length
      let visited = 0
      let inspected = 0

      for (let i = 0; i < targets.length; i += 1) {
        const { provider, home, dir, key } = targets[(start + i) % targets.length]
        if (isStopped() || limitReached(candidates, inspected)) {
          return candidates
        }
        if (!(await isRealDir(home))) {
          continue
        }
        const dirents = await listRealDir(dir).catch(() => null)
        if (!dirents) {
          continue
        }
        if (dirents.length === 0) {
          dirCursors.delete(key)
          if (provider === 'antigravity') {
            candidates.push({ path: dir, remove: () => removeEmptyRealDir(dir) })
          }
          continue
        }
        const dirStart = (dirCursors.get(key) ?? 0) % dirents.length
        for (let j = 0; j < dirents.length; j += 1) {
          if (isStopped() || limitReached(candidates, inspected)) {
            return candidates
          }
          const idx = (dirStart + j) % dirents.length
          dirCursors.set(key, (idx + 1) % dirents.length)
          const entry = dirents[idx]
          if (++visited % YIELD_EVERY === 0) {
            await yieldToEventLoop()
          }
          if (!entry.isFile() || !SESSION_FILE_NAME_RE.test(entry.name)) {
            continue
          }
          inspected += 1
          const filePath = join(dir, entry.name)
          if (await checkRemovable(filePath, nowMs)) {
            candidates.push({ path: filePath, remove: makeRemover(provider, dir, filePath) })
          }
        }
      }
      return candidates
    }
  }
}
