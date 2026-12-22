import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { prepareLogin } from './antigravity-default-store'
import { selectedAgyProfile, terminalStore } from './profiles/agy-profile-launch'
import * as profiles from './profiles/antigravity-profile-paths'
import * as fs from 'node:fs/promises'
import { win32, basename, dirname, join, resolve } from 'node:path'
import { normalizeRuntimePathForComparison as normPath } from '../../shared/file-access/cross-platform-path'
import * as agyPaths from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isNativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { structuredAgentSessionHostRefusal } from '../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { hasPersistedStructuredAgentSessionDatabaseFile } from '../runtime/agent-session/records/persisted-agent-session-database-file'
import { antigravitySessionSlotsRoot } from './agy-stranded-login'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { stageAntigravitySessionMigration } from './antigravity-session-migration'

const SLOT_CONCURRENCY = 32
const slotTurns = new Map<string, Promise<unknown>>()
const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => {
    const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : null
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : Promise.reject(e)
  })
const lockKey = (dir: string) => normPath(resolve(dir))
const withLockKey = <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const next = (slotTurns.get(key) ?? Promise.resolve()).then(run, run)
  slotTurns.set(key, next)
  return next.finally(() => {
    if (slotTurns.get(key) === next) {
      slotTurns.delete(key)
    }
  })
}

export const withAntigravitySlotTurn = <T>(slotDir: string, run: () => Promise<T>): Promise<T> =>
  withLockKey(lockKey(slotDir), run)

export function withAntigravitySlotTurns<T>(
  slotDirs: readonly string[],
  run: () => Promise<T>
): Promise<T> {
  const keys = [...new Set(slotDirs.map(lockKey))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const nest = (i: number): Promise<T> =>
    i >= keys.length ? run() : withLockKey(keys[i], () => nest(i + 1))
  return nest(0)
}

export function isAntigravityConversationOwnedByChat(convId: string, excludeId?: string): boolean {
  const host = getStructuredAgentSessionHost()
  return host
    ? host.deps.store
        .listConversations()
        .some(
          (r) =>
            r.provider === 'antigravity' &&
            r.sessionId !== excludeId &&
            r.providerHandleChain.some((l) => l.handle.nativeId === convId)
        )
    : structuredAgentSessionHostRefusal() !== null
}

export async function isAntigravityConversationOwnedOrUnknown(
  convId: string,
  dataDir?: string | null,
  excludeId?: string
): Promise<boolean> {
  return getStructuredAgentSessionHost()
    ? isAntigravityConversationOwnedByChat(convId, excludeId)
    : structuredAgentSessionHostRefusal() !== null ||
        Boolean(dataDir && (await hasPersistedStructuredAgentSessionDatabaseFile(dataDir)))
}

export type AntigravitySlotRootOptions = { userHome?: string; platform?: NodeJS.Platform }

export function antigravitySessionSlotRoots(
  dataDir: string,
  options?: AntigravitySlotRootOptions
): string[] {
  const primary = antigravitySessionSlotsRoot(dataDir)
  const plat = options?.platform ?? process.platform
  const home = options?.userHome ?? antigravityUserHome(process.env, plat)
  if (plat !== 'win32' || !home) {
    return [primary]
  }
  const geminiDir = win32.join(home, '.gemini')
  const fallback = win32.join(geminiDir, 'sessions')
  return win32.isAbsolute(win32.relative(geminiDir, primary)) &&
    lockKey(fallback) !== lockKey(primary)
    ? [primary, fallback]
    : [primary]
}

async function validSlotRoot(base: string, ...segs: string[]) {
  let [cur, real] = [resolve(base), await statSafe(fs.realpath(resolve(base)))]
  for (const seg of real ? segs : []) {
    cur = join(cur, seg)
    const s = await statSafe(fs.lstat(cur))
    const next = s?.isDirectory() && !s.isSymbolicLink() ? await statSafe(fs.realpath(cur)) : null
    if (!next || normPath(next) !== normPath(join(real!, seg))) {
      return null
    }
    real = next
  }
  return real ? cur : null
}

export async function validAntigravitySessionSlotRoots(
  dataDir: string,
  opts?: AntigravitySlotRootOptions
): Promise<string[]> {
  const dir = resolve(dataDir)
  const [seg, pDir, id] = [basename(antigravitySessionSlotsRoot(dir)), dirname(dir), basename(dir)]
  const root = profiles.ANTIGRAVITY_PROFILES_DIR_NAME
  const prof = basename(pDir) === root && profiles.isValidAntigravityAccountId(id)
  const home = !prof && (opts?.userHome ?? antigravityUserHome(process.env, opts?.platform))
  const extra = home && antigravitySessionSlotRoots(dir, opts).length > 1
  const out = await Promise.all([
    prof ? validSlotRoot(dirname(pDir), root, id, seg) : validSlotRoot(dir, seg),
    ...(extra ? [validSlotRoot(home, '.gemini', 'sessions')] : [])
  ])
  return out.filter((r): r is string => r !== null)
}

export async function hasCommittedAntigravityConversationDb(
  storeDir: string,
  convId: string
): Promise<boolean> {
  const dbPath = join(storeDir, 'conversations', `${convId}.db`)
  const [db, marker] = await Promise.all([
    statSafe(fs.lstat(dbPath)),
    statSafe(fs.lstat(`${dbPath}.migrating`))
  ])
  return Boolean(db?.isFile() && db.nlink === 1 && !marker)
}

export type SlotFindOpts = AntigravitySlotRootOptions & {
  excludeSlotDir?: string
  assertCurrent?: () => void
}

export async function findInAntigravitySlots<T>(
  dataDir: string,
  probe: (slotDir: string) => Promise<T | null>,
  options?: SlotFindOpts
): Promise<T | null> {
  const excluded = options?.excludeSlotDir ? lockKey(options.excludeSlotDir) : null
  const slots: string[] = []
  for (const root of await validAntigravitySessionSlotRoots(dataDir, options)) {
    options?.assertCurrent?.()
    for (const e of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
      const dir = join(root, e.name)
      if (e.isDirectory() && isNativeChatScratchFolderName(e.name) && lockKey(dir) !== excluded) {
        slots.push(dir)
      }
    }
  }
  for (let i = 0; i < slots.length; i += SLOT_CONCURRENCY) {
    options?.assertCurrent?.()
    for (const hit of await Promise.all(slots.slice(i, i + SLOT_CONCURRENCY).map(probe))) {
      if (hit !== null) {
        return hit
      }
    }
  }
  return null
}

export const findAntigravitySlotForConversation = (
  dataDir: string,
  convId: string,
  options?: SlotFindOpts
): Promise<string | null> =>
  isSafeAntigravityConversationId(convId)
    ? findInAntigravitySlots(
        dataDir,
        async (d) => ((await hasCommittedAntigravityConversationDb(d, convId)) ? d : null),
        options
      )
    : Promise.resolve(null)

export async function prepareAntigravitySlotResumeForTerminal(
  input: AntigravitySlotRootOptions & {
    dataDirectory: string
    filePath: string
    profileDir?: string
    sessionId?: string
    isConversationOwned?: (convId: string) => boolean | Promise<boolean>
  }
): Promise<boolean> {
  const { dataDirectory, filePath, sessionId } = input
  const convId = agyPaths.antigravityConversationIdFromTranscriptPath(filePath)
  const rawSlot = agyPaths.antigravityHomeDirFromTranscriptPath(filePath)
  const isOwned =
    input.isConversationOwned ??
    ((id: string) => isAntigravityConversationOwnedOrUnknown(id, dataDirectory))
  if (
    !convId ||
    !rawSlot ||
    !isSafeAntigravityConversationId(convId) ||
    (sessionId !== undefined && sessionId.trim() !== convId) ||
    (await isOwned(convId))
  ) {
    return false
  }
  const slot = resolve(rawSlot)
  const plat = input.platform ?? process.platform
  const userHome = input.userHome ?? antigravityUserHome(process.env, plat)
  if (!userHome) {
    return false
  }
  const external = join(userHome, '.gemini', 'antigravity-cli')
  const profile =
    input.profileDir ??
    (agyProfileRoutingEnabled()
      ? (await selectedAgyProfile(dataDirectory, userHome))?.profileDir
      : undefined)
  const terminal = agyProfileRoutingEnabled() && !profile
  if (
    profile &&
    (await profiles.requireAntigravityProfile(dataDirectory, basename(profile), userHome)) !==
      profile
  ) {
    return false
  }
  const fromCli = profile && slot === external
  if (!fromCli && !isNativeChatScratchFolderName(basename(slot))) {
    return false
  }
  const stat = await statSafe(fs.lstat(slot))
  const parent =
    stat && !stat.isSymbolicLink() && stat.isDirectory()
      ? await statSafe(fs.realpath(dirname(slot)))
      : null
  const canonical = terminal
    ? terminalStore(dataDirectory, convId)
    : profile
      ? profiles.antigravityProfileAppDataDir(profile)
      : external
  const norm = parent ? normPath(parent) : null
  const roots = norm
    ? await validAntigravitySessionSlotRoots(dataDirectory, { userHome, platform: plat })
    : []
  if (norm && profile) {
    roots.push(...(await validAntigravitySessionSlotRoots(profile, { userHome, platform: plat })))
  }
  const realRoots = await Promise.all(roots.map((r) => statSafe(fs.realpath(r))))
  if (
    !norm ||
    (!terminal && lockKey(canonical) === lockKey(slot)) ||
    (!fromCli && !realRoots.some((r) => r && normPath(r) === norm))
  ) {
    return false
  }
  return withAntigravitySlotTurns([slot, canonical], async () => {
    if (
      (await isOwned(convId)) ||
      (await hasCommittedAntigravityConversationDb(terminal ? external : canonical, convId)) ||
      !(await hasCommittedAntigravityConversationDb(slot, convId))
    ) {
      return false
    }
    if (terminal) {
      const changed = !(await hasCommittedAntigravityConversationDb(canonical, convId))
      if (changed) {
        await stageAntigravitySessionMigration(slot, canonical, convId, false, plat)
        if (!(await hasCommittedAntigravityConversationDb(canonical, convId))) {
          return false
        }
      }
      const login = { userHome, canonicalAppDataDir: external, isGoogleLogin: true }
      await prepareLogin(login, canonical)
      return changed
    }
    const staged = await stageAntigravitySessionMigration(slot, canonical, convId, !profile, plat)
    if (profile) {
      return hasCommittedAntigravityConversationDb(canonical, convId)
    }
    if (!staged) {
      return false
    }
    try {
      await staged.commit()
      return true
    } catch (error) {
      await staged.discard().catch(() => undefined)
      throw error
    }
  })
}
