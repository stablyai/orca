// Per-run ownership proof and realpath containment for headless Antigravity avatar runs.
import { constants, type Stats } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { antigravityUserHome } from '../antigravity/antigravity-chat-user-skills'
import { profileDirectoryIdentity } from '../antigravity/profiles/antigravity-profile-paths'
import { createdAtOrAfterSnapshot, isDirectChildInRoot } from './avatar-image-file-read'
import {
  antigravityConversationIds,
  isAntigravityConversationId
} from './avatar-image-agent-output'

const MAX_OWNED_CONVERSATION_IDS = 32

export type DirIdentity = { realPath: string; dev: number; ino: number }
type DirObservation = { identity: DirIdentity; birthtimeMs: number; mtimeMs: number }
export type SubdirInspect =
  | { status: 'missing' }
  | { status: 'invalid' }
  | ({ status: 'ok' } & DirObservation)

export type AntigravityPrivateProfileTarget = { profileDir: string; profileIdentity: string }

export type AntigravityPreRunSnapshot =
  | { ok: false; reason: string }
  | {
      ok: true
      startedAtMs: number
      userHome: string
      geminiDir: string
      privateProfileIdentity?: string
      geminiAtStart: DirIdentity | null
      homeAtStart: DirIdentity | null
      brainAtStart: DirIdentity | null
      conversationsAtStart: DirIdentity | null
      preExistingIds: ReadonlySet<string>
    }

export type VerifiedAntigravityRoots = {
  home: DirIdentity
  brain: DirIdentity | null
  conversations: DirIdentity | null
}

export function isNodeEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export function sameDirIdentity(expected: DirIdentity, actual: DirIdentity): boolean {
  const samePath =
    normalizeRuntimePathForComparison(actual.realPath) ===
    normalizeRuntimePathForComparison(expected.realPath)
  return (
    samePath && (expected.ino === 0 || (actual.dev === expected.dev && actual.ino === expected.ino))
  )
}

/** Observes a directory's canonical path and inode consistently from the same filesystem object. */
async function observeDirectory(path: string, followSymlink: boolean): Promise<SubdirInspect> {
  const verifyRealMatches = async (stats: Stats): Promise<SubdirInspect> => {
    const realPath = stats.isDirectory() ? await realpath(path).catch(() => null) : null
    const after = realPath ? await lstat(realPath).catch(() => null) : null
    if (
      !realPath ||
      !after?.isDirectory() ||
      (stats.ino !== 0 && (after.dev !== stats.dev || after.ino !== stats.ino))
    ) {
      return { status: 'invalid' }
    }
    return {
      status: 'ok',
      identity: { realPath, dev: after.dev, ino: after.ino },
      birthtimeMs: stats.birthtimeMs,
      mtimeMs: stats.mtimeMs
    }
  }

  if (!followSymlink && process.platform !== 'win32' && constants.O_DIRECTORY) {
    let handle
    try {
      handle = await open(
        path,
        constants.O_RDONLY | constants.O_DIRECTORY | (constants.O_NOFOLLOW ?? 0)
      )
    } catch (error) {
      return isNodeEnoent(error) ? { status: 'missing' } : { status: 'invalid' }
    }
    try {
      return await verifyRealMatches(await handle.stat())
    } finally {
      await handle.close()
    }
  }
  let before
  try {
    before = await (followSymlink ? stat(path) : lstat(path))
  } catch (error) {
    return isNodeEnoent(error) ? { status: 'missing' } : { status: 'invalid' }
  }
  return verifyRealMatches(before)
}

export async function resolveDirIdentity(
  path: string,
  followSymlink: boolean
): Promise<DirIdentity | null> {
  const observed = await observeDirectory(path, followSymlink)
  return observed.status === 'ok' ? observed.identity : null
}

/** Verifies `childName` is a real non-symlink directory directly inside `parentRealPath`. */
export async function inspectRealSubdir(
  parentRealPath: string,
  childName: string
): Promise<SubdirInspect> {
  const observed = await observeDirectory(join(parentRealPath, childName), false)
  if (observed.status !== 'ok') {
    return observed
  }
  return isDirectChildInRoot(parentRealPath, observed.identity.realPath)
    ? observed
    : { status: 'invalid' }
}

async function collectDirEntryIds(
  dirPath: string,
  stripExtension: boolean,
  into: Set<string>
): Promise<boolean> {
  let entries: string[]
  try {
    entries = await readdir(dirPath)
  } catch (error) {
    return isNodeEnoent(error)
  }
  for (const entry of entries) {
    const lower = entry.toLowerCase()
    into.add(lower)
    const dot = stripExtension ? lower.indexOf('.') : -1
    if (dot > 0) {
      into.add(lower.slice(0, dot))
    }
  }
  return true
}

function failSnapshot(reason: string): AntigravityPreRunSnapshot {
  console.warn(`[avatar-generation] Refusing Antigravity run: ${reason}`)
  return { ok: false, reason }
}

function makeSnapshot(
  base: Pick<
    Extract<AntigravityPreRunSnapshot, { ok: true }>,
    'startedAtMs' | 'userHome' | 'geminiDir' | 'privateProfileIdentity' | 'preExistingIds'
  >,
  geminiAtStart: DirIdentity | null = null,
  homeAtStart: DirIdentity | null = null,
  brainAtStart: DirIdentity | null = null,
  conversationsAtStart: DirIdentity | null = null
): AntigravityPreRunSnapshot {
  return { ok: true, ...base, geminiAtStart, homeAtStart, brainAtStart, conversationsAtStart }
}

async function verifyPrivateProfileRoot(dir: string, expectedIdentity: string) {
  const [actualIdentity, current] = await Promise.all([
    profileDirectoryIdentity(dir).catch(() => null),
    resolveDirIdentity(dir, false)
  ])
  return actualIdentity === expectedIdentity ? current : null
}

/** Snapshots existing conversation IDs and root identities before spawning `agy`; fails closed on error or symlinked roots. */
export async function snapshotAntigravityPreRun(
  env: NodeJS.ProcessEnv | undefined,
  profile?: AntigravityPrivateProfileTarget
): Promise<AntigravityPreRunSnapshot> {
  const startedAtMs = Date.now()
  const userHome = antigravityUserHome(env ?? process.env)
  const geminiDir = profile?.profileDir ?? join(userHome, '.gemini')
  const preExistingIds = new Set<string>()
  const base = {
    startedAtMs,
    userHome,
    geminiDir,
    privateProfileIdentity: profile?.profileIdentity,
    preExistingIds
  }
  let geminiAtStart: DirIdentity | null
  if (profile) {
    geminiAtStart = await verifyPrivateProfileRoot(geminiDir, profile.profileIdentity)
    if (!geminiAtStart) {
      return failSnapshot('managed Antigravity profile root is missing, symlinked, or swapped')
    }
  } else {
    try {
      await lstat(geminiDir)
    } catch (error) {
      return isNodeEnoent(error) ? makeSnapshot(base) : failSnapshot('unable to inspect ~/.gemini')
    }
    // A pre-existing symlinked `~/.gemini` is allowed only if its resolved target stays fixed across the run.
    geminiAtStart = await resolveDirIdentity(geminiDir, true)
    if (!geminiAtStart) {
      return failSnapshot('~/.gemini is not a readable directory')
    }
  }

  const homeInspect = await inspectRealSubdir(geminiAtStart.realPath, 'antigravity-cli')
  if (homeInspect.status === 'invalid') {
    return failSnapshot('~/.gemini/antigravity-cli is symlinked or unreadable')
  }
  if (homeInspect.status === 'missing') {
    return makeSnapshot(base, geminiAtStart)
  }

  const homeAtStart = homeInspect.identity
  const [brain, conversations, annotations] = await Promise.all([
    inspectRealSubdir(homeAtStart.realPath, 'brain'),
    inspectRealSubdir(homeAtStart.realPath, 'conversations'),
    inspectRealSubdir(homeAtStart.realPath, 'annotations')
  ])
  if (brain.status === 'invalid' || conversations.status === 'invalid') {
    return failSnapshot('antigravity-cli brain or conversations folder is symlinked or unreadable')
  }
  const brainOk =
    brain.status !== 'ok' ||
    (await collectDirEntryIds(brain.identity.realPath, false, preExistingIds))
  const convOk =
    conversations.status !== 'ok' ||
    (await collectDirEntryIds(conversations.identity.realPath, true, preExistingIds))
  if (!brainOk || !convOk) {
    return failSnapshot('unable to read antigravity-cli brain or conversations folder')
  }
  // annotations is never read or deleted; collect IDs best-effort without blocking runs if inaccessible.
  if (annotations.status === 'ok') {
    await collectDirEntryIds(annotations.identity.realPath, true, preExistingIds)
  }

  return makeSnapshot(
    base,
    geminiAtStart,
    homeAtStart,
    brain.status === 'ok' ? brain.identity : null,
    conversations.status === 'ok' ? conversations.identity : null
  )
}

/** Conversation IDs emitted by `agy` that did not exist before this run started, capped after excluding pre-existing IDs. */
export function ownedAntigravityConversationIds(
  stdout: string,
  snapshot: AntigravityPreRunSnapshot
): string[] {
  if (!snapshot.ok) {
    return []
  }
  return antigravityConversationIds(stdout)
    .filter(
      (id) => isAntigravityConversationId(id) && !snapshot.preExistingIds.has(id.toLowerCase())
    )
    .slice(0, MAX_OWNED_CONVERSATION_IDS)
}

async function verifySubdirAfterRun(
  realHome: string,
  name: 'brain' | 'conversations',
  atStart: DirIdentity | null
): Promise<DirIdentity | null> {
  const inspected = await inspectRealSubdir(realHome, name)
  return inspected.status === 'ok' && (!atStart || sameDirIdentity(atStart, inspected.identity))
    ? inspected.identity
    : null
}

async function verifyGeminiRootAfterRun(
  snapshot: Extract<AntigravityPreRunSnapshot, { ok: true }>
): Promise<string | null> {
  if (snapshot.geminiAtStart) {
    const current = snapshot.privateProfileIdentity
      ? await verifyPrivateProfileRoot(snapshot.geminiDir, snapshot.privateProfileIdentity)
      : await resolveDirIdentity(snapshot.geminiDir, true)
    return current && sameDirIdentity(snapshot.geminiAtStart, current) ? current.realPath : null
  }
  if (snapshot.privateProfileIdentity) {
    return null
  }
  const [current, realUserHome] = await Promise.all([
    resolveDirIdentity(snapshot.geminiDir, false),
    realpath(snapshot.userHome).catch(() => null)
  ])
  return current && realUserHome && isDirectChildInRoot(realUserHome, current.realPath)
    ? current.realPath
    : null
}

/** Verifies `~/.gemini/antigravity-cli`, `brain`, and `conversations` stay real and unswapped after `agy` exits. */
export async function resolveVerifiedAntigravityRoots(
  snapshot: AntigravityPreRunSnapshot
): Promise<VerifiedAntigravityRoots | null> {
  const realGemini = snapshot.ok ? await verifyGeminiRootAfterRun(snapshot) : null
  const home = realGemini ? await inspectRealSubdir(realGemini, 'antigravity-cli') : null
  if (
    !snapshot.ok ||
    home?.status !== 'ok' ||
    (snapshot.homeAtStart && !sameDirIdentity(snapshot.homeAtStart, home.identity))
  ) {
    return null
  }
  const [brain, conversations] = await Promise.all([
    verifySubdirAfterRun(home.identity.realPath, 'brain', snapshot.brainAtStart),
    verifySubdirAfterRun(home.identity.realPath, 'conversations', snapshot.conversationsAtStart)
  ])
  return { home: home.identity, brain, conversations }
}

/** Resolves `brain/<id>` only when it is a newly created real directory directly inside `realBrain`. */
export async function resolveContainedAntigravityConversationDir(
  realBrain: string,
  conversationId: string,
  startedAtMs: number
): Promise<DirIdentity | null> {
  if (!isAntigravityConversationId(conversationId)) {
    return null
  }
  const inspected = await inspectRealSubdir(realBrain, conversationId)
  return inspected.status === 'ok' && createdAtOrAfterSnapshot(inspected, startedAtMs)
    ? inspected.identity
    : null
}
