// Best-effort, symlink-safe, atomic copy of forked visuals and their relative scratch images.

import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES,
  findNativeChatVisualImageRefs
} from '../../../shared/native-chat/visuals/native-chat-visual-images'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'
import { readLocalFileBounded } from '../../filesystem/local-file-io/local-regular-file-read'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { nativeChatScratchFolderFor } from './native-chat-scratch-folder'
import {
  NATIVE_CHAT_VISUAL_OPEN_FLAGS,
  readNativeChatVisualFile
} from './native-chat-visual-file-read'
import { nativeChatVisualImageSpellings } from './native-chat-visual-image-read'

const SCOPE = 'nativeChatVisuals.forkCopy'
const MAX_VISUAL_FILES = 64
const MAX_TOTAL_FILES = 256
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const TMP_FLAGS =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
const SKIP_CODES = new Set(['EEXIST', 'ELOOP', 'EMLINK'])
const NO_LINK_CODES = new Set(['EPERM', 'ENOTSUP', 'ENOSYS'])
const ABSOLUTE_SRC = /^(?:file:\/\/|[A-Za-z]:[\\/]|\/)/i
const errCode = (e: unknown): string => (e instanceof Error && 'code' in e ? String(e.code) : '')
const isDir = (path: string) =>
  lstat(path).then(
    (s) => s.isDirectory(),
    () => false
  )
type CopyCtx = {
  sourceResolved: string
  sourceReal: string
  target: string
  targetReal: string
  files: number
  bytes: number
  seen: Set<string>
  logger?: StructuredAgentSessionLogger
}

async function ensureDir(dir: string, rootReal: string): Promise<boolean> {
  await mkdir(dir, { mode: 0o700 }).catch((e: unknown) => {
    if (errCode(e) !== 'EEXIST') {
      throw e
    }
  })
  return (await isDir(dir)) && isDescendantOrEqualExact(await realpath(dir), rootReal)
}

function warnCopyError(ctx: CopyCtx, error: unknown): void {
  const code = errCode(error)
  const tooLarge = error instanceof Error && error.message.startsWith('File too large')
  if (!isDefinitiveAbsence(error) && !SKIP_CODES.has(code) && !tooLarge) {
    ctx.logger?.warn('fork scratch copy failed', { scope: SCOPE, code, error })
  }
}

async function publishIfAbsent(dst: string, payload: Buffer, ctx: CopyCtx): Promise<boolean> {
  if (!(await lstat(dst).then(() => false, isDefinitiveAbsence))) {
    return true
  }
  const tmpPath = join(dirname(dst), `.orca-copy-${randomUUID()}`)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(tmpPath, TMP_FLAGS, 0o600)
    await handle.writeFile(payload)
    await handle.close()
    handle = null
    await link(tmpPath, dst).catch(async (error: unknown) => {
      if (!NO_LINK_CODES.has(errCode(error))) {
        throw error
      }
      handle = await open(dst, TMP_FLAGS, 0o600)
      await handle.writeFile(payload)
    })
    ctx.bytes -= payload.length
    return true
  } catch (error) {
    warnCopyError(ctx, error)
    return false
  } finally {
    await Promise.allSettled([handle?.close(), unlink(tmpPath)])
  }
}

async function copyImage(ctx: CopyCtx, src: string, before: Stats, dst: string): Promise<boolean> {
  if (ctx.files <= 0 || ctx.bytes <= 0) {
    return false
  }
  ctx.files -= 1
  let srcHandle: Awaited<ReturnType<typeof open>> | null = null
  try {
    if (!isDescendantOrEqualExact(await realpath(src), ctx.sourceReal)) {
      return false
    }
    srcHandle = await open(src, NATIVE_CHAT_VISUAL_OPEN_FLAGS)
    const stats = await srcHandle.stat()
    const limit = Math.min(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES, ctx.bytes)
    if (
      !stats.isFile() ||
      stats.dev !== before.dev ||
      stats.ino !== before.ino ||
      stats.size > limit
    ) {
      return false
    }
    return await publishIfAbsent(dst, await readLocalFileBounded(srcHandle, limit, stats.size), ctx)
  } catch (error) {
    warnCopyError(ctx, error)
    return false
  } finally {
    await srcHandle?.close().catch(() => undefined)
  }
}

async function copyReferencedImages(ctx: CopyCtx, html: string): Promise<void> {
  for (const { src } of findNativeChatVisualImageRefs(html)) {
    if (ABSOLUTE_SRC.test(src)) {
      continue
    }
    for (const candidate of nativeChatVisualImageSpellings(src)) {
      const resolvedSrc = resolve(ctx.sourceResolved, candidate)
      const rel = relative(ctx.sourceResolved, resolvedSrc)
      if (
        !rel ||
        !isDescendantOrEqualExact(resolvedSrc, ctx.sourceResolved) ||
        rel.split(sep).some((p) => p.startsWith('.'))
      ) {
        continue
      }
      if (ctx.seen.has(rel)) {
        break
      }
      const before = await lstat(resolvedSrc).catch(() => null)
      if (!before?.isFile()) {
        continue
      }
      let cur = ctx.target
      let okDir = true
      try {
        for (const seg of dirname(rel) === '.' ? [] : dirname(rel).split(/[\\/]/).filter(Boolean)) {
          cur = join(cur, seg)
          okDir = !seg.startsWith('.') && (await ensureDir(cur, ctx.targetReal))
          if (!okDir) {
            break
          }
        }
      } catch (error) {
        warnCopyError(ctx, error)
        okDir = false
      }
      if (okDir && (await copyImage(ctx, resolvedSrc, before, join(ctx.target, rel)))) {
        ctx.seen.add(rel)
        break
      }
    }
  }
}

/** Copy only visuals referenced in the forked transcript and their relative scratch images; best effort. */
export async function copyNativeChatScratchFolder(
  stateDirectory: string | undefined,
  sourceSessionId: string,
  targetSessionId: string,
  visualFiles: ReadonlySet<string> | undefined,
  logger?: StructuredAgentSessionLogger
): Promise<void> {
  if (!stateDirectory || sourceSessionId === targetSessionId || !visualFiles?.size) {
    return
  }
  try {
    const source = nativeChatScratchFolderFor(stateDirectory, sourceSessionId)
    const target = nativeChatScratchFolderFor(stateDirectory, targetSessionId)
    const root = dirname(source)
    if (dirname(target) !== root || !(await isDir(root)) || !(await isDir(source))) {
      return
    }
    const [rootReal, sourceReal] = await Promise.all([realpath(root), realpath(source)])
    if (!isDescendantOrEqualExact(sourceReal, rootReal) || !(await ensureDir(target, rootReal))) {
      return
    }
    const ctx: CopyCtx = {
      sourceResolved: resolve(source),
      sourceReal,
      target,
      targetReal: await realpath(target),
      files: MAX_TOTAL_FILES,
      bytes: MAX_TOTAL_BYTES,
      seen: new Set(),
      logger
    }
    for (const file of [...visualFiles].slice(-MAX_VISUAL_FILES)) {
      if (ctx.files <= 0 || ctx.bytes <= 0) {
        break
      }
      ctx.files -= 1
      const read = await readNativeChatVisualFile(source, file)
      if (read.ok && 'html' in read) {
        await publishIfAbsent(join(target, file), Buffer.from(read.html, 'utf8'), ctx)
        await copyReferencedImages(ctx, read.html)
      }
    }
  } catch (error) {
    logger?.warn('fork scratch copy failed', {
      scope: SCOPE,
      sourceSessionId,
      targetSessionId,
      error
    })
  }
}

export const copyForkedChatScratch = async (
  deps: { journalDatabase?: { stateDirectory: string }; logger?: StructuredAgentSessionLogger },
  fork: { sessionId: string; prepared?: { visualFiles?: ReadonlySet<string> } } | undefined,
  targetId: string
): Promise<void> => {
  if (fork) {
    await copyNativeChatScratchFolder(
      deps.journalDatabase?.stateDirectory,
      fork.sessionId,
      targetId,
      fork.prepared?.visualFiles,
      deps.logger
    )
  }
}
