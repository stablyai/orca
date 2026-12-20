import { isAbsolute, join, relative } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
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

function relativeWithinRoot(root: string, candidate: string): string | null {
  const rel = relative(root, candidate)
  if (!rel || isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split(/[\\/]/).includes('..')) {
    return null
  }
  return rel
}

/** Confines, validates a single-link no-follow handle before reading, and reads bounded ZIP bytes. */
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
  const params = { worktree, relativePath }
  const scope = { botId: bot.id }
  const confined = await confineBotShareFolderRead(runtime, scope, params).catch(() => null)
  if (!confined?.relativePath) {
    return { ok: false, reason: 'failed' }
  }
  const source = join(confined.realRoot, confined.relativePath)
  let opened: Awaited<ReturnType<typeof openLocalRegularFile>>
  try {
    opened = await openLocalRegularFile(source, { noFollow: true })
  } catch {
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
    // Confirm the open handle still matches the confined, symlink-free path before reading.
    const [current, canonical, linkInfo] = await Promise.all([
      confineBotShareFolderRead(runtime, scope, params),
      realpath(source),
      lstat(source)
    ]).catch(() => [null, null, null] as const)
    if (
      !current ||
      current.realRoot !== confined.realRoot ||
      current.relativePath !== confined.relativePath ||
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
