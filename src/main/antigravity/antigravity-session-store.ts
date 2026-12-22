import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { writeAntigravityChatSettings } from './antigravity-chat-account'
import assert from 'node:assert/strict'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { hasCode, statSafe, syncCopy, isLiveStore, prepareLogin } from './antigravity-default-store'
// Per-chat `--app-data-dir` slots for `agy acp`: isolated conversation stores with shared auth,
// settings, plugin data, MCP credentials and installation identity, plus recoverable lazy migration
// from canonical stores.

import {
  chatHistorySource,
  ensurePrivateSlot,
  isProfilePath
} from './profiles/antigravity-profile-session'
import { copyProfileLogin } from './profiles/antigravity-slot-credentials'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { nativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { clearStaleAgyOverrideAuthStateAt } from './agy-acp-auth-state'
import { KEYRING_MARKER, keepAgySessionKeyringFallback } from './agy-credential-presence'
import { copyAgyLoginIntoAppDataDir } from './agy-login-copy'
import { antigravitySessionSlotsRoot } from './agy-stranded-login'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { linkAntigravityFolder } from './antigravity-chat-user-skills'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import { linkAntigravitySlotPluginBin } from './antigravity-plugin-bin'
import {
  removeStagedMigrationFiles,
  stageAntigravitySessionMigration
} from './antigravity-session-migration'
import {
  findAntigravitySlotForConversation,
  hasCommittedAntigravityConversationDb,
  isAntigravityConversationOwnedOrUnknown,
  withAntigravitySlotTurn,
  withAntigravitySlotTurns
} from './antigravity-session-slot-lookup'

const FB = ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS', 'EACCES'] as const
const ignore =
  (...c: readonly string[]) =>
  (e: unknown) => {
    if (!hasCode(e, ...c)) {
      throw e
    }
  }
/** Links a slot's copy of shared agy state to the canonical file. `seed` creates a missing canonical
 *  MCP token file; `linkMissing` links even without a canonical file, so the first writer creates
 *  it through the link and every slot keeps sharing it. */
async function linkSharedFile(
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

export { antigravitySessionSlotsRoot, withAntigravitySlotTurn }

export const antigravitySessionSlotDir = (dataDirectory: string, sessionId: string) =>
  join(antigravitySessionSlotsRoot(dataDirectory), nativeChatScratchFolderName(sessionId))

/** Resolves `--app-data-dir` for `agy` (joined beneath `--gemini-dir` even when absolute). */
export function resolveAntigravitySessionSlot(dataDir: string, sessionId: string, gemini: string) {
  const desired = resolve(antigravitySessionSlotDir(dataDir, sessionId))
  const resolvedGemini = resolve(gemini)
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

export async function prepareAntigravitySessionStore(input: {
  dataDirectory: string
  sessionId: string
  geminiDir: string
  canonicalAppDataDir: string
  isOrcaOwnedHome: boolean
  userHome: string
  /** The environment agy launches with, which picks its credential store. */
  env?: NodeJS.ProcessEnv
  isGoogleLogin: boolean
  antigravityChatAuth?: AntigravityChatAuthConfig
  clearOverrideAuthState: boolean
  resumeNativeId?: string
  forkSlotReserved?: boolean
  sourceSlotDir?: string
  moveSource?: boolean
  assertCurrent?: () => void
  platform?: NodeJS.Platform
  isConversationOwnedByOtherChat?: (convId: string) => boolean
}): Promise<{
  slotDir: string
  commitMigration?: () => Promise<void>
  discardMigration?: () => Promise<void>
}> {
  const plat = input.platform ?? process.platform
  const { geminiDir, resumeNativeId, assertCurrent } = input
  const { slotDir } = resolveAntigravitySessionSlot(input.dataDirectory, input.sessionId, geminiDir)
  const isOwnedElsewhere =
    input.isConversationOwnedByOtherChat ??
    ((id: string) =>
      isAntigravityConversationOwnedOrUnknown(id, input.dataDirectory, input.sessionId))
  const live = isLiveStore(input)
  const canAdoptFromSlot = async (id: string) =>
    (live ? isSafeAntigravityConversationId(id) : !(await isOwnedElsewhere(id))) &&
    !(await hasCommittedAntigravityConversationDb(slotDir, id)) &&
    !(await hasCommittedAntigravityConversationDb(input.canonicalAppDataDir, id)) &&
    (!live || !(await isOwnedElsewhere(id)))
  const findSource = (id: string) =>
    live && input.isGoogleLogin
      ? chatHistorySource({ data: input.dataDirectory, user: input.userHome, id }, assertCurrent)
      : findAntigravitySlotForConversation(input.dataDirectory, id, {
          ...input,
          excludeSlotDir: slotDir
        })
  const preSlotSource =
    resumeNativeId && !input.sourceSlotDir && (await canAdoptFromSlot(resumeNativeId))
      ? await findSource(resumeNativeId)
      : null
  const canon = input.canonicalAppDataDir
  const managed = isProfilePath(geminiDir)
  const run = async () => {
    input.assertCurrent?.()
    if (live) {
      const id = resumeNativeId
      assert(id === undefined || isSafeAntigravityConversationId(id))
      let source = input.forkSlotReserved
        ? (input.sourceSlotDir ?? canon)
        : preSlotSource && id && (await canAdoptFromSlot(id)) && preSlotSource
      const committed = hasCommittedAntigravityConversationDb
      if (!id || (!source && !(await committed(slotDir, id)))) {
        if (input.isGoogleLogin) {
          return { slotDir: canon }
        }
        // Changing authentication must not persist a method override in the system store.
        source = id && canon
      }
      if (id && source) {
        assert(await committed(source, id), 'Missing Antigravity conversation database')
        await stageAntigravitySessionMigration(source, slotDir, id, false, plat, assertCurrent)
        assert(await committed(slotDir, id), 'Missing Antigravity conversation database')
      }
      assertCurrent?.()
      return prepareLogin(input, slotDir)
    }
    if (managed && input.canonicalAppDataDir !== antigravityCanonicalAppDataDir(geminiDir, false)) {
      throw new Error('Unexpected Antigravity profile store')
    }
    const identity = managed ? await ensurePrivateSlot(slotDir) : undefined
    if (input.isOrcaOwnedHome && agyProfileRoutingEnabled()) {
      return prepareLogin(input, slotDir, migrate)
    }
    await fs.mkdir(join(slotDir, 'conversations'), { recursive: true, mode: 0o700 })
    if (plat !== 'win32') {
      await fs.chmod(slotDir, 0o700)
    }
    const canonExists = (await statSafe(fs.stat(canon)))?.isDirectory() === true
    if (input.isOrcaOwnedHome) {
      await fs.mkdir(join(canon, 'plugin_data'), { recursive: true, mode: 0o700 })
    }
    for (const d of ['plugin_data', 'skills'] as const) {
      await linkAntigravityFolder(join(slotDir, d), join(canon, d), plat).catch((e: unknown) => {
        console.warn(`[antigravity] ${d} not linked into the session slot:`, slotDir, e)
      })
    }
    await linkAntigravitySlotPluginBin({
      slotDir,
      dataDirectory: input.dataDirectory,
      canonicalAppDataDir: canon,
      useCanonical: canonExists || input.isOrcaOwnedHome,
      platform: plat
    }).catch((e: unknown) => {
      console.warn('[antigravity] plugin_bin not linked into the session slot:', slotDir, e)
    })
    // agy rewrites its per-session MCP tool cache here; through an untraversable link it falls back
    // to strict schema validation, so unlink links older builds made.
    const mcpCache = join(slotDir, 'mcp')
    await statSafe(fs.lstat(mcpCache))
      .then((st) => (st?.isSymbolicLink() ? fs.unlink(mcpCache) : undefined))
      .catch((e: unknown) => {
        console.warn('[antigravity] shared mcp not unlinked from the session slot:', slotDir, e)
      })
    const auth = input.antigravityChatAuth
    await (managed && auth?.method === 'oauth-business'
      ? writeAntigravityChatSettings(geminiDir, auth, {}, assertCurrent, slotDir)
      : syncCopy(join(canon, 'settings.json'), join(slotDir, 'settings.json'), plat))
    if (!managed) {
      const { userHome, isGoogleLogin, env, isOrcaOwnedHome } = input
      const mcp = 'mcp_oauth_tokens.json'
      await linkSharedFile(join(canon, mcp), join(slotDir, mcp), plat, isOrcaOwnedHome, canonExists)
      await shareAntigravityInstallationId(canon, slotDir, (source, target) =>
        linkSharedFile(source, target, plat, false, false)
      )
      const login = await copyAgyLoginIntoAppDataDir(slotDir, userHome, isGoogleLogin, env)
      if (login === 'pending') {
        throw new Error('Antigravity is switching accounts; try again in a moment.')
      }
      if (!login || !(await keepAgySessionKeyringFallback(input, slotDir).catch(() => false))) {
        const marker = join(slotDir, KEYRING_MARKER)
        await syncCopy(join(canon, KEYRING_MARKER), marker, plat, true).catch(() => undefined)
      }
    }
    if (input.clearOverrideAuthState) {
      await clearStaleAgyOverrideAuthStateAt(join(slotDir, 'cache', 'acp-auth-state.json'))
    }
    return migrate(identity)
  }
  async function migrate(identity?: string) {
    const usePreSlot = Boolean(
      preSlotSource &&
      input.resumeNativeId &&
      (await canAdoptFromSlot(input.resumeNativeId)) &&
      (await hasCommittedAntigravityConversationDb(preSlotSource, input.resumeNativeId))
    )
    const srcDir = input.sourceSlotDir ?? (usePreSlot ? preSlotSource! : canon)
    const move = !managed && (input.moveSource ?? !input.sourceSlotDir)
    if (move) {
      await sweepStaleAntigravityMigrations(srcDir, slotDir, resumeNativeId, assertCurrent)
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
    if (managed) {
      await copyProfileLogin(geminiDir, slotDir, assertCurrent, identity)
    }
    return migration
      ? { slotDir, commitMigration: migration.commit, discardMigration: migration.discard }
      : { slotDir }
  }
  const turns = preSlotSource ? [preSlotSource, slotDir] : [slotDir]
  return input.forkSlotReserved ? run() : withAntigravitySlotTurns(turns, run)
}
