import { constants } from 'node:fs'
import { lstat, open, readlink, realpath, type FileHandle } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../shared/agent-session/agent-session-attachments'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { confineBotShareFolderRead } from './team-share/bot-share-folder'

export type BotHomeZipReadResult =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: 'failed' | 'too-large' }

const PINNED_DIR_FLAGS =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0)

function relativeWithinRoot(root: string, candidate: string): string | null {
  const rel = relative(root, candidate)
  if (!rel || isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split(/[\\/]/).includes('..')) {
    return null
  }
  return rel
}

/** Syntactically matches a candidate ZIP path against the bot workspace root or its canonical alias without opening the candidate. */
export async function resolveBotHomeWorkspaceZipRelativePath(
  runtime: Pick<OrcaRuntimeService, 'resolveRuntimeFileTarget'>,
  bot: { folderWorkspaceId: string },
  zipPath: string
): Promise<{ worktree: string; relativePath: string } | null> {
  if (zipPath.split(/[\\/]/).includes('..')) {
    return null
  }
  const worktree = folderWorkspaceKey(bot.folderWorkspaceId)
  const target = await runtime.resolveRuntimeFileTarget(worktree).catch(() => null)
  if (!target || target.executionHostId !== 'local') {
    return null
  }
  const root = target.worktree.path
  const relativePath =
    relativeWithinRoot(root, zipPath) ??
    (await realpath(root).then(
      (realRoot) => relativeWithinRoot(realRoot, zipPath),
      () => null
    ))
  return relativePath ? { worktree, relativePath } : null
}

type OpenedConfinedZip = Awaited<ReturnType<typeof openLocalRegularFile>> & {
  verifyParents: () => Promise<boolean>
  closeParents: () => Promise<void>
}

async function openConfinedZipNoFollow(
  realRoot: string,
  relativePath: string
): Promise<OpenedConfinedZip | null> {
  const segments = relativePath.split('/').filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return null
  }
  const parents = segments.slice(0, -1)
  const leaf = segments.at(-1)!
  const expected = join(realRoot, ...segments)

  if (process.platform === 'linux') {
    // Walk every parent directory via pinned /proc/self/fd handles so a parent symlink swap cannot redirect open.
    let dirHandle: FileHandle
    try {
      dirHandle = await open(realRoot, PINNED_DIR_FLAGS)
    } catch {
      return null
    }
    try {
      if ((await readlink(`/proc/self/fd/${dirHandle.fd}`).catch(() => null)) !== realRoot) {
        return null
      }
      for (const segment of parents) {
        const next = await open(join(`/proc/self/fd/${dirHandle.fd}`, segment), PINNED_DIR_FLAGS)
        await dirHandle.close().catch(() => undefined)
        dirHandle = next
      }
      const opened = await openLocalRegularFile(join(`/proc/self/fd/${dirHandle.fd}`, leaf), {
        noFollow: true
      })
      const verifyParents = async () =>
        (await readlink(`/proc/self/fd/${opened.handle.fd}`).catch(() => null)) === expected
      if (!(await verifyParents())) {
        await opened.handle.close().catch(() => undefined)
        return null
      }
      return { ...opened, verifyParents, closeParents: async () => undefined }
    } catch {
      return null
    } finally {
      await dirHandle.close().catch(() => undefined)
    }
  }

  // Non-Linux fallback: pin parent directory handles where O_DIRECTORY exists and re-verify every parent identity across open and read.
  const dirHandles: FileHandle[] = []
  const pinnedSteps: { step: string; dev: number; ino: number; handle: FileHandle | null }[] = []
  const pinDirs = process.platform !== 'win32' && Boolean(constants.O_DIRECTORY)
  const closeParents = async () => {
    await Promise.all(dirHandles.map((handle) => handle.close().catch(() => undefined)))
  }
  let handedOff = false
  try {
    const checkDir = async (step: string) => {
      const handle = pinDirs ? await open(step, PINNED_DIR_FLAGS) : null
      if (handle) {
        dirHandles.push(handle)
      }
      const entry = await lstat(step)
      const fdStat = handle ? await handle.stat() : null
      if (
        entry.isSymbolicLink() ||
        !entry.isDirectory() ||
        (await realpath(step)) !== step ||
        (fdStat && (fdStat.dev !== entry.dev || fdStat.ino !== entry.ino))
      ) {
        return false
      }
      pinnedSteps.push({ step, dev: entry.dev, ino: entry.ino, handle })
      return true
    }
    if (!(await checkDir(realRoot))) {
      return null
    }
    let current = realRoot
    for (const segment of parents) {
      current = join(current, segment)
      if (!(await checkDir(current))) {
        return null
      }
    }
    const leafPath = join(current, leaf)
    if (process.platform === 'win32') {
      const preLeaf = await lstat(leafPath)
      if (preLeaf.isSymbolicLink() || !preLeaf.isFile() || preLeaf.nlink !== 1) {
        return null
      }
    }
    const verifyParents = async () => {
      for (const { step, dev, ino, handle } of pinnedSteps) {
        const afterDir = await lstat(step).catch(() => null)
        if (
          !afterDir ||
          afterDir.isSymbolicLink() ||
          !afterDir.isDirectory() ||
          afterDir.dev !== dev ||
          afterDir.ino !== ino ||
          (await realpath(step).catch(() => null)) !== step
        ) {
          return false
        }
        if (handle) {
          const fdStat = await handle.stat().catch(() => null)
          if (!fdStat || fdStat.dev !== dev || fdStat.ino !== ino) {
            return false
          }
        }
      }
      return true
    }
    const opened = await openLocalRegularFile(leafPath, { noFollow: true })
    if (!(await verifyParents())) {
      await opened.handle.close().catch(() => undefined)
      return null
    }
    handedOff = true
    return { ...opened, verifyParents, closeParents }
  } catch {
    return null
  } finally {
    if (!handedOff) {
      await closeParents()
    }
  }
}

async function verifyOpenedPathMatches(
  source: string,
  stats: OpenedConfinedZip['stats'],
  verifyParents: OpenedConfinedZip['verifyParents']
): Promise<boolean> {
  if (process.platform === 'linux') {
    return verifyParents()
  }
  if (!(await verifyParents())) {
    return false
  }
  const canonical = await realpath(source).catch(() => null)
  const linkInfo = await lstat(source).catch(() => null)
  if (
    canonical !== source ||
    !linkInfo ||
    linkInfo.isSymbolicLink() ||
    !linkInfo.isFile() ||
    linkInfo.nlink !== 1 ||
    linkInfo.dev !== stats.dev ||
    linkInfo.ino !== stats.ino ||
    linkInfo.size !== stats.size ||
    linkInfo.mtimeMs !== stats.mtimeMs ||
    linkInfo.ctimeMs !== stats.ctimeMs
  ) {
    return false
  }
  return verifyParents()
}

/** Confines, opens every parent and leaf without following symlinks, validates single-link identity before read, and reads bounded ZIP bytes. */
export async function readConfinedBotHomeZip(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  bot: { id: string; folderWorkspaceId: string },
  zipPath: string
): Promise<BotHomeZipReadResult> {
  const located = await resolveBotHomeWorkspaceZipRelativePath(runtime, bot, zipPath)
  if (!located) {
    return { ok: false, reason: 'failed' }
  }
  const { worktree, relativePath } = located
  const requestedRelativePath = relativePath.split(/[\\/]/).filter(Boolean).join('/')
  const params = { worktree, relativePath }
  const scope = { botId: bot.id }
  const confined = await confineBotShareFolderRead(runtime, scope, params).catch(() => null)
  // Reject internal workspace symlinks instead of following confinement's realpath resolution.
  if (!confined?.relativePath || confined.relativePath !== requestedRelativePath) {
    return { ok: false, reason: 'failed' }
  }
  const source = join(confined.realRoot, requestedRelativePath)
  const opened = await openConfinedZipNoFollow(confined.realRoot, requestedRelativePath)
  if (!opened) {
    return { ok: false, reason: 'failed' }
  }
  const { handle, stats, verifyParents, closeParents } = opened
  let result: BotHomeZipReadResult = { ok: false, reason: 'failed' }
  try {
    if (stats.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
      return { ok: false, reason: 'too-large' }
    }
    // Reject hard-linked or unlinked sources before reading any bytes.
    if (stats.nlink !== 1) {
      return { ok: false, reason: 'failed' }
    }
    const current = await confineBotShareFolderRead(runtime, scope, params).catch(() => null)
    if (
      !current ||
      current.realRoot !== confined.realRoot ||
      current.relativePath !== requestedRelativePath
    ) {
      return { ok: false, reason: 'failed' }
    }
    if (!(await verifyOpenedPathMatches(source, stats, verifyParents))) {
      return { ok: false, reason: 'failed' }
    }
    let bytes: Buffer
    try {
      bytes = await readLocalFileBounded(handle, AGENT_SESSION_ATTACHMENT_MAX_BYTES, stats.size)
    } catch (error) {
      return { ok: false, reason: error instanceof FileTooLargeError ? 'too-large' : 'failed' }
    }
    const after = await handle.stat().catch(() => null)
    if (
      !after ||
      after.nlink !== 1 ||
      after.dev !== stats.dev ||
      after.ino !== stats.ino ||
      after.size !== bytes.length ||
      after.mtimeMs !== stats.mtimeMs ||
      after.ctimeMs !== stats.ctimeMs ||
      !(await verifyOpenedPathMatches(source, stats, verifyParents))
    ) {
      return { ok: false, reason: 'failed' }
    }
    result = { ok: true, bytes }
  } finally {
    await closeParents()
    const closeFailed = await handle.close().then(
      () => false,
      () => true
    )
    if (closeFailed) {
      result = { ok: false, reason: 'failed' }
    }
  }
  return result
}
