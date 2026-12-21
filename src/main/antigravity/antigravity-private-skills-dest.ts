import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { chmod, lstat, mkdir, opendir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'

export type SkillTree = { dirs: Set<string>; files: Map<string, Buffer>; truncated: boolean }
export type FileReadResult = { kind: 'ok'; content: Buffer } | { kind: 'skip' | 'total-cap' }
export type SkillFileReader = (filePath: string, maxBytes: number) => Promise<FileReadResult>
type Budget = { visited: number; removed: number; limit: number }
type VisitOpts = { allowMissing?: boolean; repair?: boolean; maxDepth?: number }
type ParentCtx = { dir: string; leaf: string; check: () => Promise<void> }

export const MAX_SKILL_DEPTH = 6
export const MAX_SKILL_FILE_BYTES = 256 * 1024
export const MAX_DEST_CLEANUP_ENTRIES = 256
export const MAX_QUARANTINE_SIBLINGS = 2
const CAP = MAX_DEST_CLEANUP_ENTRIES
const DRAIN_OPTS: VisitOpts = { repair: true, maxDepth: 32 }

class DestOverflowError extends Error {}

const code = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
export const isMissing = (e: unknown) => code(e) === 'ENOENT' || code(e) === 'ENOTDIR'
export const isAccess = (e: unknown) => code(e) === 'EACCES' || code(e) === 'EPERM'
const isDir = (st: Stats | null): st is Stats =>
  Boolean(st && !st.isSymbolicLink() && st.isDirectory())
const ignoreMissing = (e: unknown): null => {
  if (isMissing(e)) {
    return null
  }
  throw e
}
const newBudget = (limit = CAP): Budget => ({ visited: 0, removed: 0, limit: Math.max(0, limit) })
const restBudget = (b: Budget) => newBudget(CAP - b.removed)
const drop = async (op: Promise<void>, b: Budget) => {
  await op.catch(ignoreMissing)
  b.removed += 1
}

async function retryChmod<T>(dir: string, repair: boolean, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    const canFix = repair && process.platform !== 'win32' && isAccess(e)
    if (canFix && isDir(await lstat(dir).catch(ignoreMissing))) {
      await chmod(dir, 0o700)
      return await fn()
    }
    throw e
  }
}

async function visitDestDir(
  dir: string,
  b: Budget,
  depth: number,
  opts: VisitOpts,
  onEntry: (name: string) => Promise<void>
): Promise<boolean> {
  if (depth > (opts.maxDepth ?? MAX_SKILL_DEPTH)) {
    throw new DestOverflowError()
  }
  const guard = <T>(p: Promise<T>) => (opts.allowMissing ? p.catch(ignoreMissing) : p)
  return retryChmod(dir, Boolean(opts.repair), async () => {
    const handle = await guard(opendir(dir))
    if (!handle) {
      return false
    }
    try {
      for (let entry = await guard(handle.read()); entry; entry = await guard(handle.read())) {
        if (b.visited >= b.limit) {
          throw new DestOverflowError()
        }
        b.visited += 1
        await onEntry(entry.name)
      }
      return true
    } finally {
      await handle.close().catch(() => undefined)
    }
  })
}

async function removeDirBounded(
  dir: string,
  b: Budget,
  depth: number,
  opts: VisitOpts = {},
  parent?: string
): Promise<void> {
  const repair = Boolean(opts.repair)
  const opened = await visitDestDir(dir, b, depth, { ...opts, allowMissing: true }, async (n) => {
    const child = join(dir, n)
    const st = await lstat(child).catch(ignoreMissing)
    if (st) {
      const rm = () => retryChmod(dir, repair, () => unlink(child))
      await (isDir(st) ? removeDirBounded(child, b, depth + 1, opts, dir) : drop(rm(), b))
    }
  })
  if (opened) {
    await drop(parent ? retryChmod(parent, repair, () => rmdir(dir)) : rmdir(dir), b)
  }
}

async function pruneSkillDest(root: string, tree: SkillTree, b: Budget, relDir = '', depth = 0) {
  const dir = relDir ? join(root, relDir) : root
  await visitDestDir(dir, b, depth, { allowMissing: depth > 0 }, async (name) => {
    const [path, rel] = [join(dir, name), relDir ? join(relDir, name) : name]
    const st = await lstat(path).catch(ignoreMissing)
    if (!st) {
      return
    }
    if (st.isSymbolicLink() || (!st.isDirectory() && !tree.files.has(rel))) {
      await drop(unlink(path), b)
    } else if (st.isDirectory()) {
      await (tree.dirs.has(rel)
        ? pruneSkillDest(root, tree, b, rel, depth + 1)
        : removeDirBounded(path, b, depth + 1))
    }
  })
}

async function drainQuarantines(ctx: ParentCtx, b: Budget) {
  const prefix = `.${ctx.leaf}.quarantine.`
  const siblings: string[] = []
  let capped = false
  await visitDestDir(ctx.dir, newBudget(), 0, { allowMissing: true, maxDepth: 0 }, async (n) => {
    if (n.startsWith(prefix)) {
      siblings.push(n)
    }
  }).catch(() => (capped = true))
  if (siblings.length === 0) {
    return { remaining: 0, capped }
  }
  await ctx.check()
  let remaining = siblings.length
  for (const name of siblings.sort()) {
    if (b.visited >= b.limit) {
      break
    }
    const path = join(ctx.dir, name)
    const st = await lstat(path).catch(ignoreMissing)
    try {
      if (st) {
        const rm = () => ((b.visited += 1), drop(unlink(path), b))
        await (isDir(st) ? removeDirBounded(path, b, 0, DRAIN_OPTS) : rm())
      }
      remaining -= 1
    } catch {
      if (b.visited >= b.limit) {
        break
      }
    }
  }
  return { remaining, capped }
}

async function withDestParent(
  destRoot: string,
  segments: readonly string[],
  create: boolean,
  run: (ctx: ParentCtx) => Promise<unknown>
): Promise<void> {
  const pin = await openPinnedSubdirectory(destRoot, segments.slice(0, -1), {
    create,
    rejectLinks: true
  }).catch((e: unknown) => (create ? Promise.reject(e) : ignoreMissing(e)))
  if (!pin) {
    if (create) {
      throw new Error(`Could not open private skills parent: ${join(destRoot, ...segments)}`)
    }
    return
  }
  try {
    await run({ dir: pin.dirPath, leaf: segments.at(-1)!, check: pin.assertStillContained })
  } finally {
    await pin.close()
  }
}

async function resolveTargetDir(ctx: ParentCtx, b: Budget): Promise<string | null> {
  const target = join(ctx.dir, ctx.leaf)
  const st = await lstat(target).catch(ignoreMissing)
  if (!st) {
    return null
  }
  await ctx.check()
  if (!isDir(st)) {
    await drop(unlink(target), b)
    return null
  }
  return target
}

async function quarantineInParent(ctx: ParentCtx, cleanup: boolean, b: Budget) {
  const { remaining, capped } = await drainQuarantines(ctx, b)
  if (capped || remaining >= MAX_QUARANTINE_SIBLINGS) {
    throw new Error(`Private skills quarantine limit reached: ${join(ctx.dir, ctx.leaf)}`)
  }
  const target = await resolveTargetDir(ctx, b)
  if (!target) {
    return
  }
  const q = join(ctx.dir, `.${ctx.leaf}.quarantine.${process.pid}.${randomUUID()}`)
  await rename(target, q)
  if (cleanup && b.visited < b.limit) {
    await removeDirBounded(q, b, 0, DRAIN_OPTS).catch(() => undefined)
  }
}

export function removePrivateSkillDest(destRoot: string, segments: readonly string[]) {
  return withDestParent(destRoot, segments, false, async (ctx) => {
    const b = newBudget()
    const target = await resolveTargetDir(ctx, b)
    let quarantined = false
    if (target) {
      await removeDirBounded(target, b, 0).catch(async (error: unknown) => {
        quarantined = true
        await quarantineInParent(ctx, !(error instanceof DestOverflowError), restBudget(b))
      })
    }
    if (!quarantined && b.removed < CAP) {
      await drainQuarantines(ctx, restBudget(b))
    }
  })
}

async function writeAndSyncDest(
  destRoot: string,
  segments: readonly string[],
  tree: SkillTree,
  readFile: SkillFileReader,
  b: Budget,
  skipPrune = false
): Promise<void> {
  await withDestParent(destRoot, segments, true, (ctx) => resolveTargetDir(ctx, b))
  const pin = await openPinnedSubdirectory(destRoot, segments, { create: true, rejectLinks: true })
  if (!pin) {
    throw new Error(`Could not open private skills destination: ${join(destRoot, ...segments)}`)
  }
  try {
    if (!skipPrune && !tree.truncated) {
      await pruneSkillDest(pin.dirPath, tree, b)
    }
    for (const rel of [...tree.dirs].sort((a, bDir) => a.length - bDir.length)) {
      const dir = join(pin.dirPath, rel)
      const st = await lstat(dir).catch(ignoreMissing)
      if (!isDir(st)) {
        if (st) {
          await drop(unlink(dir), b)
        }
        await mkdir(dir, { recursive: true, mode: 0o700 })
      }
    }
    for (const [rel, content] of tree.files) {
      const target = join(pin.dirPath, rel)
      const st = await lstat(target).catch(ignoreMissing)
      if (st?.isFile() && st.nlink === 1 && st.size === content.length) {
        const cur = await readFile(target, content.length)
        if (cur.kind === 'ok' && cur.content.equals(content)) {
          continue
        }
      } else if (isDir(st)) {
        await removeDirBounded(target, b, rel.split(/[\\/]/).length)
      }
      const temp = join(dirname(target), `.skill.${process.pid}.${randomUUID()}.tmp`)
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 })
      await rename(temp, target).catch(async (error: unknown) => {
        await unlink(temp).catch(() => undefined)
        throw error
      })
    }
    await pin.assertStillContained()
  } finally {
    await pin.close()
  }
}

export async function syncPrivateSkillDest(
  destRoot: string,
  segments: readonly string[],
  tree: SkillTree,
  readFile: SkillFileReader
): Promise<void> {
  const b = newBudget()
  try {
    await writeAndSyncDest(destRoot, segments, tree, readFile, b)
  } catch (error) {
    if (tree.truncated) {
      throw error
    }
    await withDestParent(destRoot, segments, false, (ctx) =>
      quarantineInParent(ctx, !(error instanceof DestOverflowError), restBudget(b))
    )
    return writeAndSyncDest(destRoot, segments, tree, readFile, newBudget(), true).catch(
      async (rebuildError: unknown) => {
        await removePrivateSkillDest(destRoot, segments).catch(() => undefined)
        throw rebuildError
      }
    )
  }
  if (b.removed < CAP) {
    await withDestParent(destRoot, segments, false, (ctx) => drainQuarantines(ctx, restBudget(b)))
  }
}
