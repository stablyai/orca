// Per-chat `--app-data-dir` slots for `agy acp`: isolated conversation stores with shared auth,
// settings, plugin data and MCP credentials, plus recoverable lazy migration from canonical stores.

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { nativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { clearStaleAgyOverrideAuthStateAt } from './agy-acp-auth-state'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { linkAntigravityFolder } from './antigravity-chat-user-skills'
import {
  removeStagedMigrationFiles,
  stageAntigravitySessionMigration
} from './antigravity-session-migration'

const KEYRING_MARKER = join('cache', 'antigravity-keyring-unavailable')
const FB = ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EACCES'] as const
const slotTurns = new Map<string, Promise<unknown>>()
const hasCode = (e: unknown, ...c: readonly string[]) =>
  typeof e === 'object' && e !== null && 'code' in e && c.includes(String(e.code))
const ignore =
  (...c: readonly string[]) =>
  (e: unknown) => {
    if (!hasCode(e, ...c)) {
      throw e
    }
  }
const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => (hasCode(e, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(e)))

async function linkMcpTokens(
  src: string,
  dst: string,
  plat: NodeJS.Platform,
  seed: boolean,
  linkMissing: boolean
): Promise<void> {
  if (seed && !(await statSafe(fs.lstat(src)))) {
    await fs.mkdir(dirname(src), { recursive: true, mode: 0o700 })
    await fs.writeFile(src, '{}\n', { flag: 'wx', mode: 0o600 }).catch(ignore('EEXIST'))
  }
  const [s, c] = await Promise.all([statSafe(fs.stat(src)), statSafe(fs.lstat(dst))])
  if ((!s && !linkMissing) || (s && !s.isFile())) {
    if (!s && c?.isSymbolicLink()) {
      await fs.rm(dst, { force: true })
    }
    return
  }
  if (!s) {
    if (c?.isFile()) {
      return
    }
    if (c?.isSymbolicLink() && (await fs.readlink(dst).catch(() => null)) === src) {
      return
    }
    if (c) {
      await fs.rm(dst, { force: true })
    }
    await fs.symlink(src, dst, 'file').catch(ignore('EEXIST', ...FB))
    return
  }
  const same =
    plat !== 'win32'
      ? c?.isSymbolicLink() && (await fs.readlink(dst).catch(() => null)) === src
      : Boolean(c?.isFile() && c.dev === s.dev && c.ino === s.ino && s.ino !== 0)
  if (same) {
    return
  }
  await fs.rm(dst, { force: true })
  if (plat !== 'win32') {
    await fs.symlink(src, dst, 'file').catch(ignore('EEXIST', ...FB))
    return
  }
  const fb = (fn: () => Promise<void>) => (e: unknown) =>
    hasCode(e, ...FB) ? fn() : Promise.reject(e)
  await fs
    .link(src, dst)
    .catch(fb(() => fs.symlink(src, dst, 'file').catch(fb(() => fs.copyFile(src, dst)))))
}

async function linkInstallationId(
  canon: string,
  slotDir: string,
  plat: NodeJS.Platform
): Promise<void> {
  const src = join(canon, 'installation_id')
  // agy mints a fresh UUID per app-data dir, so every slot must share the canonical one.
  await fs.mkdir(canon, { recursive: true, mode: 0o700 })
  await fs
    .writeFile(src, randomUUID(), { flag: 'wx', mode: 0o600 })
    .catch(ignore('EEXIST', 'ENOTDIR', 'EISDIR'))
  await linkMcpTokens(src, join(slotDir, 'installation_id'), plat, false, true)
}

async function syncCopy(
  src: string,
  dst: string,
  plat: NodeJS.Platform,
  keepTime = false
): Promise<void> {
  const st = await statSafe(fs.stat(src))
  if (!st?.isFile()) {
    return fs.rm(dst, { force: true })
  }
  const cur = await statSafe(fs.lstat(dst))
  if (cur?.isFile() && cur.size === st.size && Math.trunc(cur.mtimeMs) === Math.trunc(st.mtimeMs)) {
    return
  }
  await fs.mkdir(dirname(dst), { recursive: true, mode: 0o700 })
  const tmp = `${dst}.${process.pid}-${randomUUID()}.tmp`
  try {
    await fs.copyFile(src, tmp, constants.COPYFILE_EXCL)
    if (!keepTime && plat !== 'win32') {
      await fs.chmod(tmp, 0o600)
    }
    await fs.utimes(tmp, st.atime, st.mtime)
    await fs.rename(tmp, dst)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

export const antigravitySessionSlotDir = (dataDirectory: string, sessionId: string) =>
  join(dataDirectory, 'agy-sessions', nativeChatScratchFolderName(sessionId))

/** Resolves `--app-data-dir` for `agy` (joined beneath `--gemini-dir` even when absolute). */
export function resolveAntigravitySessionSlot(dataDir: string, sessionId: string, gemini: string) {
  const [desired, resolvedGemini] = [
    resolve(antigravitySessionSlotDir(dataDir, sessionId)),
    resolve(gemini)
  ]
  const rel = relative(resolvedGemini, desired)
  if (!isAbsolute(rel)) {
    return { appDataArg: rel || '.', slotDir: desired }
  }
  const hash = basename(desired)
  return { appDataArg: join('sessions', hash), slotDir: join(resolvedGemini, 'sessions', hash) }
}

export const antigravityCanonicalAppDataDir = (geminiDir: string, isOrcaOwnedHome: boolean) =>
  join(geminiDir, isOrcaOwnedHome ? ANTIGRAVITY_ACP_HOME : 'antigravity-cli')

/** Removes uncommitted staged copies left by an earlier replaced or aborted migration. */
async function sweepStaleAntigravityMigrations(
  srcDir: string,
  slotDir: string,
  keepConvId?: string,
  assertCurrent?: () => void
): Promise<void> {
  if (resolve(srcDir) === resolve(slotDir)) {
    return
  }
  const entries = await fs
    .readdir(join(slotDir, 'conversations'), { withFileTypes: true })
    .catch(() => [])
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.db.migrating')) {
      continue
    }
    assertCurrent?.()
    const id = e.name.slice(0, -'.db.migrating'.length)
    if (!isSafeAntigravityConversationId(id) || id === keepConvId) {
      continue
    }
    if (!(await statSafe(fs.lstat(join(srcDir, 'conversations', `${id}.db`))))?.isFile()) {
      continue
    }
    assertCurrent?.()
    await removeStagedMigrationFiles(slotDir, id, [id])
  }
}

export function prepareAntigravitySessionStore(input: {
  dataDirectory: string
  sessionId: string
  geminiDir: string
  canonicalAppDataDir: string
  isOrcaOwnedHome: boolean
  userHome: string
  isGoogleLogin: boolean
  clearOverrideAuthState: boolean
  resumeNativeId?: string
  sourceSlotDir?: string
  moveSource?: boolean
  assertCurrent?: () => void
  platform?: NodeJS.Platform
}): Promise<{
  slotDir: string
  commitMigration?: () => Promise<void>
  discardMigration?: () => Promise<void>
}> {
  const plat = input.platform ?? process.platform
  const { slotDir } = resolveAntigravitySessionSlot(
    input.dataDirectory,
    input.sessionId,
    input.geminiDir
  )
  const run = async () => {
    input.assertCurrent?.()
    await fs.mkdir(join(slotDir, 'conversations'), { recursive: true, mode: 0o700 })
    if (plat !== 'win32') {
      await fs.chmod(slotDir, 0o700)
    }
    const canon = input.canonicalAppDataDir
    const canonExists = (await statSafe(fs.stat(canon)))?.isDirectory() === true
    if (input.isOrcaOwnedHome) {
      await fs.mkdir(join(canon, 'plugin_data'), { recursive: true, mode: 0o700 })
    }
    for (const d of ['plugin_data', 'mcp', 'skills'] as const) {
      await linkAntigravityFolder(join(slotDir, d), join(canon, d), plat).catch(() => undefined)
    }
    const mcp = 'mcp_oauth_tokens.json'
    await linkMcpTokens(
      join(canon, mcp),
      join(slotDir, mcp),
      plat,
      input.isOrcaOwnedHome,
      canonExists
    )
    await syncCopy(join(canon, 'settings.json'), join(slotDir, 'settings.json'), plat)
    await linkInstallationId(canon, slotDir, plat).catch(() => undefined)
    const login = await copyAgyLoginIntoAppDataDir(slotDir, input.userHome, input.isGoogleLogin)
    if (login === 'pending') {
      throw new Error('Antigravity is switching accounts; try again in a moment.')
    }
    await syncCopy(join(canon, KEYRING_MARKER), join(slotDir, KEYRING_MARKER), plat, true).catch(
      () => undefined
    )
    if (input.clearOverrideAuthState) {
      await clearStaleAgyOverrideAuthStateAt(join(slotDir, 'cache', 'acp-auth-state.json'))
    }
    const [srcDir, move] = [input.sourceSlotDir ?? canon, input.moveSource ?? !input.sourceSlotDir]
    if (move) {
      await sweepStaleAntigravityMigrations(
        srcDir,
        slotDir,
        input.resumeNativeId,
        input.assertCurrent
      )
    }
    const migration = input.resumeNativeId
      ? await stageAntigravitySessionMigration(
          srcDir,
          slotDir,
          input.resumeNativeId,
          move,
          plat,
          input.assertCurrent
        )
      : undefined
    return migration
      ? { slotDir, commitMigration: migration.commit, discardMigration: migration.discard }
      : { slotDir }
  }
  const next = (slotTurns.get(slotDir) ?? Promise.resolve()).then(run, run)
  slotTurns.set(slotDir, next)
  return next.finally(() => {
    if (slotTurns.get(slotDir) === next) {
      slotTurns.delete(slotDir)
    }
  })
}

export async function deleteAntigravitySessionSlot(
  dataDir: string,
  sessionId: string,
  options?: { userHome?: string; platform?: NodeJS.Platform }
): Promise<void> {
  const primary = antigravitySessionSlotDir(dataDir, sessionId)
  await fs.rm(primary, { recursive: true, force: true }).catch(() => undefined)
  const userHome = options?.userHome ?? homedir()
  if ((options?.platform ?? process.platform) === 'win32' && userHome) {
    const fb = resolveAntigravitySessionSlot(dataDir, sessionId, join(userHome, '.gemini')).slotDir
    if (resolve(fb) !== resolve(primary)) {
      await fs.rm(fb, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
