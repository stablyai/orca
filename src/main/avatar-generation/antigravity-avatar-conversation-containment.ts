// Per-run ownership proof and realpath containment for headless Antigravity avatar runs.
import { lstat, readdir, realpath, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'
import { antigravityUserHome } from '../antigravity/antigravity-chat-user-skills'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import { isDirectChildInRoot } from './avatar-image-file-read'
import {
  antigravityConversationIds,
  isAntigravityConversationId
} from './avatar-image-agent-output'

const ANTIGRAVITY_CONVERSATION_SUFFIXES = ['.db', '.db-wal', '.db-shm', '.db-journal'] as const
const FS_TIMESTAMP_SLACK_MS = 2_000

type DirIdentity = { realPath: string; dev: number; ino: number }
type SubdirInspect =
  | { status: 'missing' }
  | { status: 'invalid' }
  | { status: 'ok'; identity: DirIdentity; birthtimeMs: number; mtimeMs: number }

export type AntigravityPreRunSnapshot =
  | { ok: false; reason: string }
  | {
      ok: true
      startedAtMs: number
      userHome: string
      geminiDir: string
      geminiAtStart: DirIdentity | null
      homeAtStart: DirIdentity | null
      brainAtStart: DirIdentity | null
      conversationsAtStart: DirIdentity | null
      preExistingIds: ReadonlySet<string>
    }

export type VerifiedAntigravityRoots = {
  realHome: string
  realBrain: string | null
  realConversations: string | null
}

function sameDirIdentity(expected: DirIdentity, actual: DirIdentity): boolean {
  const samePath =
    normalizeRuntimePathForComparison(actual.realPath) ===
    normalizeRuntimePathForComparison(expected.realPath)
  return (
    samePath && (expected.ino === 0 || (actual.dev === expected.dev && actual.ino === expected.ino))
  )
}

function createdAtOrAfterSnapshot(
  stats: { birthtimeMs: number; mtimeMs: number },
  startedAtMs: number
): boolean {
  const stamp = stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs
  return stamp >= startedAtMs - FS_TIMESTAMP_SLACK_MS
}

async function resolveDirIdentity(
  path: string,
  followSymlink: boolean
): Promise<DirIdentity | null> {
  const [stats, realPath] = await Promise.all([
    (followSymlink ? stat(path) : lstat(path)).catch(() => null),
    realpath(path).catch(() => null)
  ])
  return stats?.isDirectory() && realPath ? { realPath, dev: stats.dev, ino: stats.ino } : null
}

async function inspectRealSubdir(
  parentRealPath: string,
  childName: string
): Promise<SubdirInspect> {
  const candidate = join(parentRealPath, childName)
  let stats
  try {
    stats = await lstat(candidate)
  } catch (error) {
    return isENOENT(error) ? { status: 'missing' } : { status: 'invalid' }
  }
  const realPath = stats.isDirectory() ? await realpath(candidate).catch(() => null) : null
  if (!realPath || !isDirectChildInRoot(parentRealPath, realPath)) {
    return { status: 'invalid' }
  }
  return {
    status: 'ok',
    identity: { realPath, dev: stats.dev, ino: stats.ino },
    birthtimeMs: stats.birthtimeMs,
    mtimeMs: stats.mtimeMs
  }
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
    return isENOENT(error)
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
  base: {
    startedAtMs: number
    userHome: string
    geminiDir: string
    preExistingIds: ReadonlySet<string>
  },
  geminiAtStart: DirIdentity | null = null,
  homeAtStart: DirIdentity | null = null,
  brainAtStart: DirIdentity | null = null,
  conversationsAtStart: DirIdentity | null = null
): AntigravityPreRunSnapshot {
  return { ok: true, ...base, geminiAtStart, homeAtStart, brainAtStart, conversationsAtStart }
}

/** Snapshots existing conversation IDs and root identities before spawning `agy`; fails closed on error or symlinked roots. */
export async function snapshotAntigravityPreRun(
  env: NodeJS.ProcessEnv | undefined
): Promise<AntigravityPreRunSnapshot> {
  const startedAtMs = Date.now()
  const userHome = antigravityUserHome(env ?? process.env)
  const geminiDir = join(userHome, '.gemini')
  const preExistingIds = new Set<string>()
  const base = { startedAtMs, userHome, geminiDir, preExistingIds }

  try {
    await lstat(geminiDir)
  } catch (error) {
    return isENOENT(error) ? makeSnapshot(base) : failSnapshot('unable to inspect ~/.gemini')
  }

  // A pre-existing symlinked `~/.gemini` is allowed only if its resolved target stays fixed across the run.
  const geminiAtStart = await resolveDirIdentity(geminiDir, true)
  if (!geminiAtStart) {
    return failSnapshot('~/.gemini is not a readable directory')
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

/** Conversation IDs emitted by `agy` that did not exist before this run started. */
export function ownedAntigravityConversationIds(
  stdout: string,
  snapshot: AntigravityPreRunSnapshot
): string[] {
  if (!snapshot.ok) {
    return []
  }
  return antigravityConversationIds(stdout).filter(
    (id) => isAntigravityConversationId(id) && !snapshot.preExistingIds.has(id.toLowerCase())
  )
}

async function verifySubdirAfterRun(
  realHome: string,
  name: 'brain' | 'conversations',
  atStart: DirIdentity | null
): Promise<string | null> {
  const inspected = await inspectRealSubdir(realHome, name)
  return inspected.status === 'ok' && (!atStart || sameDirIdentity(atStart, inspected.identity))
    ? inspected.identity.realPath
    : null
}

async function verifyGeminiRootAfterRun(
  snapshot: Extract<AntigravityPreRunSnapshot, { ok: true }>
): Promise<string | null> {
  if (snapshot.geminiAtStart) {
    const current = await resolveDirIdentity(snapshot.geminiDir, true)
    return current && sameDirIdentity(snapshot.geminiAtStart, current) ? current.realPath : null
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
  const realHome = home.identity.realPath
  const [realBrain, realConversations] = await Promise.all([
    verifySubdirAfterRun(realHome, 'brain', snapshot.brainAtStart),
    verifySubdirAfterRun(realHome, 'conversations', snapshot.conversationsAtStart)
  ])
  return { realHome, realBrain, realConversations }
}

/** Resolves `brain/<id>` only when it is a newly created real directory directly inside `realBrain`. */
export async function resolveContainedAntigravityConversationDir(
  realBrain: string,
  conversationId: string,
  startedAtMs: number
): Promise<string | null> {
  if (!isAntigravityConversationId(conversationId)) {
    return null
  }
  const inspected = await inspectRealSubdir(realBrain, conversationId)
  return inspected.status === 'ok' && createdAtOrAfterSnapshot(inspected, startedAtMs)
    ? inspected.identity.realPath
    : null
}

async function removeContainedConversationFile(
  realConversations: string,
  fileName: string,
  startedAtMs: number
): Promise<void> {
  const candidate = join(realConversations, fileName)
  const stats = await lstat(candidate).catch(() => null)
  if (!stats?.isFile() || !createdAtOrAfterSnapshot(stats, startedAtMs)) {
    return
  }
  const realFile = await realpath(candidate).catch(() => null)
  if (!realFile || !isDirectChildInRoot(realConversations, realFile)) {
    return
  }
  const retry = process.platform === 'win32' ? { maxRetries: 4, retryDelay: 100 } : {}
  await rm(realFile, { force: true, ...retry }).catch(() => {})
}

/** Removes only owned, verified, non-symlink conversation files and brain dirs inside `~/.gemini/antigravity-cli`. */
export async function cleanupOwnedAntigravityConversations(
  snapshot: AntigravityPreRunSnapshot,
  ownedIds: readonly string[]
): Promise<void> {
  if (!snapshot.ok || ownedIds.length === 0) {
    return
  }
  const roots = await resolveVerifiedAntigravityRoots(snapshot)
  if (!roots) {
    return
  }
  for (const id of ownedIds) {
    if (!isAntigravityConversationId(id) || snapshot.preExistingIds.has(id.toLowerCase())) {
      continue
    }
    if (roots.realConversations) {
      await Promise.all(
        ANTIGRAVITY_CONVERSATION_SUFFIXES.map((suffix) =>
          removeContainedConversationFile(
            roots.realConversations!,
            `${id}${suffix}`,
            snapshot.startedAtMs
          )
        )
      )
    }
    if (roots.realBrain) {
      const dir = await resolveContainedAntigravityConversationDir(
        roots.realBrain,
        id,
        snapshot.startedAtMs
      )
      if (dir) {
        await removeTree(dir).catch(() => {})
      }
    }
  }
}
