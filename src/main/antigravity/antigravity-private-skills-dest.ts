import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { chmod, lstat, mkdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openDirectory } from '../../shared/open-directory'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'

export type SkillTree = { dirs: Set<string>; files: Map<string, Buffer>; truncated: boolean }
export type FileReadResult = { kind: 'ok'; content: Buffer } | { kind: 'skip' | 'total-cap' }
export type SkillFileReader = (filePath: string, maxBytes: number) => Promise<FileReadResult>
type DestBudget = { remaining: number }
type ParentCtx = { dir: string; leaf: string; check: () => Promise<void> }
type ParentRun = (c: ParentCtx) => Promise<unknown>
type DirVisitor = (n: string) => Promise<boolean | void>
type Segs = readonly string[]
type SyncTarget = { root: string; segs: Segs; tree: SkillTree; read: SkillFileReader }

export const MAX_SKILL_DEPTH = 6
export const MAX_SKILL_FILE_BYTES = 256 * 1024
export const MAX_DEST_OPS = 256
export const ACTIVE_DEST_OPS = MAX_DEST_OPS + 1
export const QUARANTINE_DRAIN_OPS = MAX_DEST_OPS
export const MAX_QUARANTINE_SIBLINGS = 2

class DestOverflowError extends Error {}
class UnreclaimableQuarantineError extends Error {}

const code = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
export const isMissing = (e: unknown) => code(e) === 'ENOENT' || code(e) === 'ENOTDIR'
export const isAccess = (e: unknown) => code(e) === 'EACCES' || code(e) === 'EPERM'
const isDir = (s: Stats | null): s is Stats => Boolean(s && !s.isSymbolicLink() && s.isDirectory())
const isSame = (s: Stats | null, n: number) =>
  Boolean(s && !s.isSymbolicLink() && s.isFile() && s.nlink === 1 && s.size === n)
const ignoreMissing = (e: unknown): Promise<null> | null =>
  isMissing(e) ? null : Promise.reject(e)
const ignoreOverflow = (e: unknown) => (e instanceof DestOverflowError ? false : Promise.reject(e))
const statOrNull = (p: string) => lstat(p).catch(ignoreMissing)
const newBudget = (ops = MAX_DEST_OPS): DestBudget => ({ remaining: ops })
const takeOp = (b: DestBudget) => {
  if (b.remaining <= 0) {
    throw new DestOverflowError()
  }
  b.remaining -= 1
}
const drop = (b: DestBudget, op: () => Promise<void>) => (takeOp(b), op().catch(ignoreMissing))
const qPath = (c: ParentCtx, i: number) => join(c.dir, `.${c.leaf}.quarantine.${i}`)
const qSlots = (c: ParentCtx) =>
  Promise.all([0, 1].map(async (i) => ({ path: qPath(c, i), st: await statOrNull(qPath(c, i)) })))

async function retryChmod<T>(dir: string, repair: boolean, b: DestBudget, fn: () => Promise<T>) {
  try {
    return await fn()
  } catch (e) {
    if (repair && process.platform !== 'win32' && isAccess(e) && isDir(await statOrNull(dir))) {
      await (b.remaining > 0 ? chmod(dir, 0o700) : Promise.reject(new DestOverflowError()))
      return await fn()
    }
    throw e
  }
}

async function scanDir(dir: string, opt: boolean, b: DestBudget, on: DirVisitor) {
  const g = <T>(p: Promise<T>) => (opt ? p.catch(ignoreMissing) : p)
  const h = b.remaining > 0 ? await g(openDirectory(dir)) : (takeOp(b), null)
  if (!h) {
    return false
  }
  try {
    for (;;) {
      takeOp(b)
      const e = await g(h.read())
      if (!e) {
        return ((b.remaining += 1), true)
      }
      if ((await on(e.name)) === false) {
        return true
      }
    }
  } finally {
    await h.close().catch(() => undefined)
  }
}

async function removeDirIterative(rootDir: string, b: DestBudget, repair: boolean) {
  const fullBudget = b.remaining >= MAX_DEST_OPS
  const stack: { dir: string; parent?: string }[] = [{ dir: rootDir }]
  let removed = 0
  try {
    while (stack.length > 0) {
      const cur = stack.at(-1)!
      let descended = false
      const opened = await retryChmod(cur.dir, repair, b, () =>
        scanDir(cur.dir, true, b, async (name) => {
          const [child, st] = [join(cur.dir, name), await statOrNull(join(cur.dir, name))]
          if (st && isDir(st)) {
            return (stack.push({ dir: child, parent: cur.dir }), (descended = true), false)
          }
          if (st) {
            await retryChmod(cur.dir, repair, b, () => drop(b, () => unlink(child)))
            removed += 1
          }
          return true
        })
      )
      if (!descended) {
        if (opened) {
          const rm = () => drop(b, () => rmdir(cur.dir))
          await (cur.parent ? retryChmod(cur.parent, repair, b, rm) : rm())
          removed += 1
        }
        stack.pop()
      }
    }
  } catch (e) {
    if (e instanceof DestOverflowError && removed === 0 && fullBudget) {
      throw new UnreclaimableQuarantineError(`Unreclaimable deep private skills tree: ${rootDir}`)
    }
    throw e
  }
}

async function pruneSkillDest(root: string, tree: SkillTree, b: DestBudget, rel = '', depth = 0) {
  if (depth > MAX_SKILL_DEPTH) {
    throw new DestOverflowError()
  }
  const [dir, kept]: [string, string[]] = [rel ? join(root, rel) : root, []]
  await scanDir(dir, depth > 0, b, async (name) => {
    const [path, sub] = [join(dir, name), rel ? join(rel, name) : name]
    const st = await statOrNull(path)
    if (st && (st.isSymbolicLink() || (!st.isDirectory() && !tree.files.has(sub)))) {
      await drop(b, () => unlink(path))
    } else if (st?.isDirectory()) {
      await (tree.dirs.has(sub) ? (kept.push(sub), undefined) : removeDirIterative(path, b, false))
    }
  })
  for (const sub of kept) {
    await pruneSkillDest(root, tree, b, sub, depth + 1)
  }
}

async function drainQuarantines(ctx: ParentCtx, b: DestBudget) {
  const slots = b.remaining > 0 ? (await qSlots(ctx)).filter((s) => s.st) : []
  if (slots.length === 0) {
    return
  }
  await ctx.check()
  for (const { path, st } of slots) {
    const rm = () => (isDir(st) ? removeDirIterative(path, b, true) : drop(b, () => unlink(path)))
    if (b.remaining <= 0 || !(await rm().then(() => true, ignoreOverflow))) {
      break
    }
  }
}

async function withParent(root: string, segs: Segs, create: boolean, run: ParentRun) {
  const opts = { create, rejectLinks: true }
  const pin = await openPinnedSubdirectory(root, segs.slice(0, -1), opts).catch((e: unknown) =>
    create ? Promise.reject(e) : ignoreMissing(e)
  )
  if (!pin && create) {
    throw new Error(`Could not open private skills parent: ${join(root, ...segs)}`)
  }
  if (!pin) {
    return
  }
  try {
    await run({ dir: pin.dirPath, leaf: segs.at(-1)!, check: pin.assertStillContained })
  } finally {
    await pin.close()
  }
}

async function resolveTargetDir(ctx: ParentCtx, b: DestBudget): Promise<string | null> {
  const [target, st] = [join(ctx.dir, ctx.leaf), await statOrNull(join(ctx.dir, ctx.leaf))]
  if (!st) {
    return null
  }
  await ctx.check()
  return isDir(st) ? target : (await drop(b, () => unlink(target)), null)
}

async function quarantineInParent(ctx: ParentCtx, db: DestBudget, cleanup: boolean, drain = true) {
  const free = async () => (await qSlots(ctx)).find((s) => !s.st)?.path ?? null
  const slot =
    (await free()) ??
    (drain && db.remaining > 0 ? (await drainQuarantines(ctx, db), await free()) : null)
  if (!slot) {
    throw new Error(`Private skills quarantine limit reached: ${join(ctx.dir, ctx.leaf)}`)
  }
  const target = await resolveTargetDir(ctx, db)
  if (target) {
    await rename(target, slot)
    if (cleanup && drain && db.remaining > 0) {
      await removeDirIterative(slot, db, true).catch(ignoreOverflow)
    }
  }
}

function removeDest(r: string, s: Segs, b: DestBudget, db: DestBudget, drain: boolean) {
  return withParent(r, s, false, async (ctx) => {
    const target = await resolveTargetDir(ctx, b)
    let quarantined = false
    if (target) {
      await removeDirIterative(target, b, false).catch(async (e: unknown) => {
        if (e instanceof UnreclaimableQuarantineError) {
          throw e
        }
        quarantined = true
        await quarantineInParent(ctx, db, !(e instanceof DestOverflowError), drain)
      })
    }
    if (!quarantined && drain) {
      await drainQuarantines(ctx, db)
    }
  })
}

export const removePrivateSkillDest = (r: string, s: Segs) =>
  removeDest(r, s, newBudget(), newBudget(QUARANTINE_DRAIN_OPS), true)

async function writeAndSyncDest(t: SyncTarget, b: DestBudget, skip = false) {
  await withParent(t.root, t.segs, true, (ctx) => resolveTargetDir(ctx, b))
  const pin = await openPinnedSubdirectory(t.root, t.segs, { create: true, rejectLinks: true })
  if (!pin) {
    throw new Error(`Could not open private skills destination: ${join(t.root, ...t.segs)}`)
  }
  try {
    if (!skip && !t.tree.truncated) {
      await pruneSkillDest(pin.dirPath, t.tree, b)
    }
    for (const rel of [...t.tree.dirs].sort((a, d) => a.length - d.length)) {
      const [dir, st] = [join(pin.dirPath, rel), await statOrNull(join(pin.dirPath, rel))]
      if (!isDir(st)) {
        if (st) {
          await drop(b, () => unlink(dir))
        }
        await mkdir(dir, { recursive: true, mode: 0o700 })
      }
    }
    for (const [rel, content] of t.tree.files) {
      const [target, st] = [join(pin.dirPath, rel), await statOrNull(join(pin.dirPath, rel))]
      if (isSame(st, content.length)) {
        const cur = content.length === 0 ? null : await t.read(target, content.length)
        if (!cur || (cur.kind === 'ok' && cur.content.equals(content))) {
          continue
        }
      } else if (isDir(st)) {
        await removeDirIterative(target, b, false)
      }
      const temp = join(dirname(target), `.skill.${process.pid}.${randomUUID()}.tmp`)
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 })
      await rename(temp, target).catch(async (e: unknown) => {
        await unlink(temp).catch(() => undefined)
        throw e
      })
    }
    await pin.assertStillContained()
  } finally {
    await pin.close()
  }
}

export async function syncPrivateSkillDest(r: string, s: Segs, t: SkillTree, rd: SkillFileReader) {
  const [b, db] = [newBudget(ACTIVE_DEST_OPS), newBudget(QUARANTINE_DRAIN_OPS)]
  const target: SyncTarget = { root: r, segs: s, tree: t, read: rd }
  try {
    await writeAndSyncDest(target, b)
  } catch (e) {
    if (t.truncated || e instanceof UnreclaimableQuarantineError) {
      throw e
    }
    const clean = !(e instanceof DestOverflowError)
    await withParent(r, s, false, (ctx) => quarantineInParent(ctx, db, clean))
    return writeAndSyncDest(target, b, true).catch(async (re: unknown) => {
      await removeDest(r, s, b, db, false).catch(() => undefined)
      throw re
    })
  }
  await withParent(r, s, false, (ctx) => drainQuarantines(ctx, db))
}
