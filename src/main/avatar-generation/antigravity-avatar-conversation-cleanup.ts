// Identity-bound, non-recursive cleanup for owned Antigravity avatar conversations.
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { GeneratedAvatarImage } from '../../shared/avatar-generation/avatar-generation-contract'
import {
  inspectRealSubdir,
  resolveContainedAntigravityConversationDir,
  resolveDirIdentity,
  resolveVerifiedAntigravityRoots,
  sameDirIdentity,
  type AntigravityPreRunSnapshot,
  type DirIdentity
} from './antigravity-avatar-conversation-containment'
import {
  containedAvatarImagesIn,
  createdAtOrAfterSnapshot,
  isDirectChildInRoot,
  readContainedAvatarImage
} from './avatar-image-file-read'
import { isAntigravityConversationId } from './avatar-image-agent-output'
import { isFileMissing } from '../../shared/errors/errno-code'

const ANTIGRAVITY_CONVERSATION_SUFFIXES = ['.db', '.db-wal', '.db-shm', '.db-journal'] as const
const MAX_CLEANUP_DEPTH = 16
const WINDOWS_RETRY_DELAYS_MS = [100, 250, 500]

function isTransientWindowsLock(error: unknown): boolean {
  if (process.platform !== 'win32' || typeof error !== 'object' || error === null) {
    return false
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return code === 'EBUSY' || code === 'EPERM' || code === 'ENOTEMPTY'
}

/** Runs a verified non-recursive removal; re-runs `attempt` (including all identity checks) before any Windows retry. */
async function retryVerifiedRemoval(attempt: () => Promise<void>): Promise<void> {
  const delays = process.platform === 'win32' ? WINDOWS_RETRY_DELAYS_MS : []
  for (let pass = 0; ; pass += 1) {
    try {
      await attempt()
      return
    } catch (error) {
      if (isFileMissing(error) || pass >= delays.length || !isTransientWindowsLock(error)) {
        return
      }
    }
    await delay(delays[pass])
  }
}

async function verifyParentStillMatches(expectedParent: DirIdentity): Promise<boolean> {
  const current = await resolveDirIdentity(expectedParent.realPath, false)
  return current !== null && sameDirIdentity(expectedParent, current)
}

/** Verifies a direct-child regular file via `O_NOFOLLOW` (POSIX) or `lstat`+`realpath`+`lstat` and unlinks without recursion. */
async function unlinkVerifiedOwnedFile(
  expectedParent: DirIdentity,
  fileName: string,
  startedAtMs: number,
  verifyAncestors: () => Promise<boolean>
): Promise<void> {
  await retryVerifiedRemoval(async () => {
    if (!(await verifyAncestors()) || !(await verifyParentStillMatches(expectedParent))) {
      return
    }
    const candidate = join(expectedParent.realPath, fileName)
    const before = await lstat(candidate).catch(() => null)
    if (!before?.isFile() || !createdAtOrAfterSnapshot(before, startedAtMs)) {
      return
    }
    const realFile = await realpath(candidate).catch(() => null)
    if (!realFile || !isDirectChildInRoot(expectedParent.realPath, realFile)) {
      return
    }
    if (process.platform !== 'win32' && constants.O_NOFOLLOW) {
      let handle
      try {
        handle = await open(realFile, constants.O_RDONLY | constants.O_NOFOLLOW)
      } catch {
        return
      }
      try {
        const fdStat = await handle.stat()
        if (
          !fdStat.isFile() ||
          !createdAtOrAfterSnapshot(fdStat, startedAtMs) ||
          (before.ino !== 0 && (fdStat.dev !== before.dev || fdStat.ino !== before.ino))
        ) {
          return
        }
      } finally {
        await handle.close()
      }
    } else {
      const after = await lstat(realFile).catch(() => null)
      if (
        !after?.isFile() ||
        !createdAtOrAfterSnapshot(after, startedAtMs) ||
        (before.ino !== 0 && (after.dev !== before.dev || after.ino !== before.ino))
      ) {
        return
      }
    }
    if (!(await verifyParentStillMatches(expectedParent))) {
      return
    }
    await unlink(realFile)
  })
}

async function unlinkSymlinkEntryInsideOwnedDir(
  expectedParent: DirIdentity,
  entryName: string,
  verifyAncestors: () => Promise<boolean>
): Promise<void> {
  await retryVerifiedRemoval(async () => {
    if (!(await verifyAncestors()) || !(await verifyParentStillMatches(expectedParent))) {
      return
    }
    const candidate = join(expectedParent.realPath, entryName)
    const stats = await lstat(candidate).catch(() => null)
    if (!stats?.isSymbolicLink()) {
      return
    }
    // `unlink` removes only the symlink entry itself and never follows or deletes its target.
    await unlink(candidate)
  })
}

/** Bottom-up, identity-bound cleanup using non-recursive `unlink` + `rmdir`; never runs blind `rm -rf` on shared paths. */
async function removeVerifiedDirectoryTree(
  expectedDir: DirIdentity,
  startedAtMs: number,
  verifyAncestors: () => Promise<boolean>,
  depth = 0
): Promise<void> {
  if (depth > MAX_CLEANUP_DEPTH) {
    return
  }
  if (!(await verifyAncestors()) || !(await verifyParentStillMatches(expectedDir))) {
    return
  }
  let entries: string[]
  try {
    entries = await readdir(expectedDir.realPath)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!(await verifyAncestors()) || !(await verifyParentStillMatches(expectedDir))) {
      return
    }
    const candidate = join(expectedDir.realPath, entry)
    const stats = await lstat(candidate).catch(() => null)
    if (!stats) {
      continue
    }
    if (stats.isSymbolicLink()) {
      await unlinkSymlinkEntryInsideOwnedDir(expectedDir, entry, verifyAncestors)
    } else if (stats.isDirectory()) {
      const child = await inspectRealSubdir(expectedDir.realPath, entry)
      if (child.status === 'ok' && createdAtOrAfterSnapshot(child, startedAtMs)) {
        await removeVerifiedDirectoryTree(
          child.identity,
          startedAtMs,
          async () => (await verifyAncestors()) && (await verifyParentStillMatches(expectedDir)),
          depth + 1
        )
      }
    } else if (stats.isFile()) {
      await unlinkVerifiedOwnedFile(expectedDir, entry, startedAtMs, verifyAncestors)
    }
  }
  await retryVerifiedRemoval(async () => {
    if (!(await verifyAncestors()) || !(await verifyParentStillMatches(expectedDir))) {
      return
    }
    // `rmdir` removes only an empty directory; a replacement non-empty folder fails with ENOTEMPTY.
    await rmdir(expectedDir.realPath)
  })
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
  const verifyConversationsRoot = async (): Promise<boolean> => {
    if (!roots.conversations) {
      return false
    }
    const current = await resolveVerifiedAntigravityRoots(snapshot)
    return (
      current?.conversations !== null &&
      current !== null &&
      sameDirIdentity(roots.conversations, current.conversations)
    )
  }
  const verifyBrainRoot = async (): Promise<boolean> => {
    if (!roots.brain) {
      return false
    }
    const current = await resolveVerifiedAntigravityRoots(snapshot)
    return (
      current?.brain !== null && current !== null && sameDirIdentity(roots.brain, current.brain)
    )
  }

  for (const id of ownedIds) {
    if (!isAntigravityConversationId(id) || snapshot.preExistingIds.has(id.toLowerCase())) {
      continue
    }
    if (roots.conversations) {
      const convRoot = roots.conversations
      await Promise.all(
        ANTIGRAVITY_CONVERSATION_SUFFIXES.map((suffix) =>
          unlinkVerifiedOwnedFile(
            convRoot,
            `${id}${suffix}`,
            snapshot.startedAtMs,
            verifyConversationsRoot
          )
        )
      )
    }
    if (roots.brain) {
      const convDir = await resolveContainedAntigravityConversationDir(
        roots.brain.realPath,
        id,
        snapshot.startedAtMs
      )
      if (convDir) {
        await removeVerifiedDirectoryTree(convDir, snapshot.startedAtMs, verifyBrainRoot)
      }
    }
  }
}

/** Reads the first valid image from owned conversations (main first, then subagents), re-verifying ownership after open. */
export async function readOwnedAntigravityAvatarImage(
  snapshot: AntigravityPreRunSnapshot,
  ownedIds: readonly string[]
): Promise<GeneratedAvatarImage | null> {
  if (!snapshot.ok || ownedIds.length === 0) {
    return null
  }
  const roots = await resolveVerifiedAntigravityRoots(snapshot)
  if (!roots?.brain) {
    return null
  }
  const expectedBrain = roots.brain
  for (const id of ownedIds) {
    const convDir = await resolveContainedAntigravityConversationDir(
      expectedBrain.realPath,
      id,
      snapshot.startedAtMs
    )
    if (!convDir) {
      continue
    }
    const candidates = await containedAvatarImagesIn(convDir.realPath, snapshot.startedAtMs)
    const verifyStillAuthorized = async (): Promise<boolean> => {
      const current = await resolveVerifiedAntigravityRoots(snapshot)
      if (!current?.brain || !sameDirIdentity(expectedBrain, current.brain)) {
        return false
      }
      const currentConv = await resolveContainedAntigravityConversationDir(
        current.brain.realPath,
        id,
        snapshot.startedAtMs
      )
      return currentConv !== null && sameDirIdentity(convDir, currentConv)
    }
    for (const candidate of candidates) {
      const image = await readContainedAvatarImage(candidate, verifyStillAuthorized).catch(
        () => null
      )
      if (image) {
        return image
      }
    }
  }
  return null
}
