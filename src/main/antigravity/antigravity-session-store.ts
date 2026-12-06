// Per-chat `--app-data-dir` slots for `agy acp`: isolated conversation stores with shared auth,
// settings, plugin data and MCP credentials, plus recoverable lazy migration from canonical stores.

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { copyPath } from '../../shared/copy-path'
import { nativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { clearStaleAgyOverrideAuthStateAt } from './agy-acp-auth-state'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { linkAntigravityFolder } from './antigravity-chat-user-skills'

const KEYRING_MARKER = join('cache', 'antigravity-keyring-unavailable')
const DB_SFX = ['', '-wal', '-shm', '-journal'] as const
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
  const same =
    plat !== 'win32' || !s
      ? c?.isSymbolicLink() && (await fs.readlink(dst).catch(() => null)) === src
      : Boolean(c?.isFile() && c.dev === s.dev && c.ino === s.ino && s.ino !== 0)
  if (same) {
    return
  }
  await fs.rm(dst, { force: true })
  if (plat !== 'win32' || !s) {
    await fs.symlink(src, dst, 'file').catch(ignore('EEXIST', ...FB))
    return
  }
  const fb = (fn: () => Promise<void>) => (e: unknown) =>
    hasCode(e, ...FB) ? fn() : Promise.reject(e)
  await fs
    .link(src, dst)
    .catch(fb(() => fs.symlink(src, dst, 'file').catch(fb(() => fs.copyFile(src, dst)))))
}

async function syncCopy(src: string, dst: string, keepTime = false): Promise<void> {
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
    await copyPath(src, tmp, { force: true, preserveTimestamps: true })
    if (!keepTime && process.platform !== 'win32') {
      await fs.chmod(tmp, 0o600)
    }
    await fs.rename(tmp, dst)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
}

const snapDb = async (dir: string, id: string) =>
  (
    await Promise.all(
      DB_SFX.map(async (s) => {
        const st = await statSafe(fs.lstat(join(dir, 'conversations', `${id}.db${s}`)))
        return st?.isFile() ? `${s}:${st.size}:${Math.trunc(st.mtimeMs)}` : `${s}:-`
      })
    )
  ).join('|')

async function stageMigration(
  srcDir: string,
  slotDir: string,
  convId: string,
  move: boolean,
  plat: NodeJS.Platform,
  assertCurrent?: () => void
): Promise<(() => Promise<void>) | undefined> {
  assertCurrent?.()
  const destDb = join(slotDir, 'conversations', `${convId}.db`)
  const marker = `${destDb}.migrating`
  const [hasDest, hasMarker] = await Promise.all([
    statSafe(fs.lstat(destDb)),
    statSafe(fs.lstat(marker))
  ])
  if (
    !isSafeAntigravityConversationId(convId) ||
    resolve(srcDir) === resolve(slotDir) ||
    (hasDest && !hasMarker)
  ) {
    return undefined
  }
  const srcDb = join(srcDir, 'conversations', `${convId}.db`)
  const dbStat = await statSafe(fs.lstat(srcDb))
  if (!dbStat?.isFile()) {
    return undefined
  }
  const artifacts = new Set<string>([srcDb])
  const copyBrain = async (id: string) => {
    assertCurrent?.()
    const srcBrain = join(srcDir, 'brain', id)
    if (!(await statSafe(fs.lstat(srcBrain)))?.isDirectory()) {
      return false
    }
    await copyPath(srcBrain, join(slotDir, 'brain', id), {
      recursive: true,
      force: true,
      filter: async (p) => (assertCurrent?.(), !(await statSafe(fs.lstat(p)))?.isSymbolicLink())
    })
    artifacts.add(srcBrain)
    return true
  }
  if (await copyBrain(convId)) {
    const subs = await fs
      .readdir(join(srcDir, 'brain', convId, '.system_generated', 'subagents'), {
        withFileTypes: true
      })
      .catch(() => [])
    for (const e of subs) {
      const child = e.name.endsWith('.json') ? e.name.slice(0, -5) : ''
      if (e.isFile() && child !== convId && isSafeAntigravityConversationId(child)) {
        await copyBrain(child)
      }
    }
  }
  const chmodPrivate = (p: string) => (plat === 'win32' ? Promise.resolve() : fs.chmod(p, 0o600))
  assertCurrent?.()
  const snap = await snapDb(srcDir, convId)
  for (const sfx of ['-wal', '-shm', '-journal'] as const) {
    assertCurrent?.()
    const [from, to] = [`${srcDb}${sfx}`, `${destDb}${sfx}`]
    await fs.rm(to, { force: true })
    if ((await statSafe(fs.lstat(from)))?.isFile()) {
      await fs.copyFile(from, to)
      await chmodPrivate(to)
      artifacts.add(from)
    }
  }
  const tmp = `${destDb}.${process.pid}-${randomUUID()}.tmp`
  try {
    await fs.copyFile(srcDb, tmp, constants.COPYFILE_EXCL)
    await chmodPrivate(tmp)
    await fs.utimes(tmp, dbStat.atime, dbStat.mtime)
    if (move) {
      await fs.writeFile(marker, '', { mode: 0o600 })
    }
    await fs.rename(tmp, destDb)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
  const mutated = (await snapDb(srcDir, convId)) !== snap
  let done = false
  return move
    ? async () => {
        if (done) {
          return
        }
        done = true
        if (!mutated && (await snapDb(srcDir, convId)) === snap) {
          await Promise.all(
            [...artifacts].map((p) =>
              fs.rm(p, { recursive: true, force: true }).catch(() => undefined)
            )
          )
        }
        await fs.rm(marker, { force: true }).catch(() => undefined)
      }
    : undefined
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
}): Promise<{ slotDir: string; commitMigration?: () => Promise<void> }> {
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
    await syncCopy(join(canon, 'settings.json'), join(slotDir, 'settings.json'))
    const login = await copyAgyLoginIntoAppDataDir(slotDir, input.userHome, input.isGoogleLogin)
    if (login === 'pending') {
      throw new Error('Antigravity is switching accounts; try again in a moment.')
    }
    await syncCopy(join(canon, KEYRING_MARKER), join(slotDir, KEYRING_MARKER), true).catch(
      () => undefined
    )
    if (input.clearOverrideAuthState) {
      await clearStaleAgyOverrideAuthStateAt(join(slotDir, 'cache', 'acp-auth-state.json'))
    }
    const [srcDir, move] = [input.sourceSlotDir ?? canon, input.moveSource ?? !input.sourceSlotDir]
    const commitMigration = input.resumeNativeId
      ? await stageMigration(srcDir, slotDir, input.resumeNativeId, move, plat, input.assertCurrent)
      : undefined
    return commitMigration ? { slotDir, commitMigration } : { slotDir }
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
  if ((options?.platform ?? process.platform) === 'win32' && options?.userHome) {
    const fb = resolveAntigravitySessionSlot(
      dataDir,
      sessionId,
      join(options.userHome, '.gemini')
    ).slotDir
    if (resolve(fb) !== resolve(primary)) {
      await fs.rm(fb, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
