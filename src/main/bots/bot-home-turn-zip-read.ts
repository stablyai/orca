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

async function openConfinedZipNoFollow(
  realRoot: string,
  relativePath: string
): Promise<Awaited<ReturnType<typeof openLocalRegularFile>> | null> {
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
      if ((await readlink(`/proc/self/fd/${opened.handle.fd}`).catch(() => null)) !== expected) {
        await opened.handle.close().catch(() => undefined)
        return null
      }
      return opened
    } catch {
      return null
    } finally {
      await dirHandle.close().catch(() => undefined)
    }
  }

  // Non-Linux fallback: pin parent handles where O_DIRECTORY exists and verify every parent is symlink-free.
  const dirHandles: FileHandle[] = []
  try {
    let current = realRoot
    for (const segment of parents) {
      const step = join(current, segment)
      if (process.platform !== 'win32' && constants.O_DIRECTORY) {
        dirHandles.push(await open(step, PINNED_DIR_FLAGS))
      }
      const entry = await lstat(step)
      if (entry.isSymbolicLink() || !entry.isDirectory() || (await realpath(step)) !== step) {
        return null
      }
      current = step
    }
    return await openLocalRegularFile(join(current, leaf), { noFollow: true })
  } catch {
    return null
  } finally {
    await Promise.all(dirHandles.map((handle) => handle.close().catch(() => undefined)))
  }
}

/** Confines, opens every parent and leaf without following symlinks, validates single-link identity before read, and reads bounded ZIP bytes. */
export async function readConfinedBotHomeZip(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'resolveRuntimeFileTarget'>,
  bot: { id: string; folderWorkspaceId: string },
  zipPath: string
): Promise<BotHomeZipReadResult> {
  if (zipPath.split(/[\\/]/).includes('..')) {
    return { ok: false, reason: 'failed' }
  }
  const worktree = folderWorkspaceKey(bot.folderWorkspaceId)
  const target = await runtime.resolveRuntimeFileTarget(worktree).catch(() => null)
  if (!target || target.executionHostId !== 'local') {
    return { ok: false, reason: 'failed' }
  }
  const root = target.worktree.path
  // Accept both the registered workspace spelling and its canonical alias without resolving untrusted target paths.
  const relativePath =
    relativeWithinRoot(root, zipPath) ??
    (await realpath(root).then(
      (realRoot) => relativeWithinRoot(realRoot, zipPath),
      () => null
    ))
  if (!relativePath) {
    return { ok: false, reason: 'failed' }
  }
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
  const { handle, stats } = opened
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
    if (process.platform === 'linux') {
      if ((await readlink(`/proc/self/fd/${handle.fd}`).catch(() => null)) !== source) {
        return { ok: false, reason: 'failed' }
      }
    } else {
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
        return { ok: false, reason: 'failed' }
      }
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
      after.ctimeMs !== stats.ctimeMs
    ) {
      return { ok: false, reason: 'failed' }
    }
    result = { ok: true, bytes }
  } finally {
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
