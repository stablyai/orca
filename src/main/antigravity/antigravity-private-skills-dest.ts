import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { chmod, lstat, mkdir, opendir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openPinnedSubdirectory } from './antigravity-orca-home-config-sync'

export type SkillTree = { dirs: Set<string>; files: Map<string, Buffer>; truncated: boolean }
export type FileReadResult = { kind: 'ok'; content: Buffer } | { kind: 'skip' | 'total-cap' }
export type SkillFileReader = (filePath: string, maxBytes: number) => Promise<FileReadResult>
type DestBudget = { remaining: number }
type ParentCtx = { dir: string; leaf: string; check: () => Promise<void> }
type ParentRun = (c: ParentCtx) => Promise<unknown>
type SyncTarget = { root: string; segs: readonly string[]; tree: SkillTree; read: SkillFileReader }

export const MAX_SKILL_DEPTH = 6
export const MAX_SKILL_FILE_BYTES = 256 * 1024
export const MAX_DEST_OPS = 256
export const MAX_QUARANTINE_SIBLINGS = 2
let qSeq = 0

class DestOverflowError extends Error {}
class UnreclaimableQuarantineError extends Error {}

const code = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
export const isMissing = (e: unknown) => code(e) === 'ENOENT' || code(e) === 'ENOTDIR'
export const isAccess = (e: unknown) => code(e) === 'EACCES' || code(e) === 'EPERM'
const isDir = (s: Stats | null): s is Stats => Boolean(s && !s.isSymbolicLink() && s.isDirectory())
const isSame = (s: Stats | null, n: number) =>
  Boolean(s && !s.isSymbolicLink() && s.isFile() && s.nlink === 1 && s.size === n)
const ignoreMissing = (e: unknown): null => {
  if (isMissing(e)) {
    return null
  }
  throw e
}
const ignoreOverflow = (e: unknown) => (e instanceof DestOverflowError ? false : Promise.reject(e))
const statOrNull = (p: string) => lstat(p).catch(ignoreMissing)
const newBudget = (): DestBudget => ({ remaining: MAX_DEST_OPS })
const takeOp = (b: DestBudget) => {
  if (b.remaining <= 0) {
    throw new DestOverflowError()
  }
  b.remaining -= 1
}
const drop = (b: DestBudget, op: () => Promise<void>) => (takeOp(b), op().catch(ignoreMissing))
const qTag = () => `${String(Date.now()).padStart(13, '0')}.${String((qSeq += 1)).padStart(6, '0')}`

async function retryChmod<T>(dir: string, repair: boolean, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (repair && process.platform !== 'win32' && isAccess(e) && isDir(await statOrNull(dir))) {
      await chmod(dir, 0o700)
      return await fn()
    }
    throw e
  }
}

async function scanDir(dir: string, opt: boolean, on: (n: string) => Promise<boolean | void>) {
  const g = <T>(p: Promise<T>) => (opt ? p.catch(ignoreMissing) : p)
  const h = await g(opendir(dir))
  if (!h) {
    return false
  }
  try {
    for (let e = await g(h.read()); e; e = await g(h.read())) {
      if ((await on(e.name)) === false) {
        break
      }
    }
    return true
  } finally {
    await h.close().catch(() => undefined)
  }
}

async function removeDirIterative(rootDir: string, b: DestBudget, repair: boolean) {
  const stack: { dir: string; parent?: string }[] = [{ dir: rootDir }]
  let [removed, maxDepth] = [0, 0]
  try {
    while (stack.length > 0) {
      const cur = stack.at(-1)!
      maxDepth = Math.max(maxDepth, stack.length)
      let descended = false
      const opened = await retryChmod(cur.dir, repair, () =>
        scanDir(cur.dir, true, async (name) => {
          takeOp(b)
          const [child, st] = [join(cur.dir, name), await statOrNull(join(cur.dir, name))]
          if (st && isDir(st)) {
            return (stack.push({ dir: child, parent: cur.dir }), (descended = true), false)
          }
          if (st) {
            await drop(b, () => retryChmod(cur.dir, repair, () => unlink(child)))
            removed += 1
          }
          return true
        })
      )
      if (!descended) {
        if (opened) {
          const rm = () => rmdir(cur.dir)
          await drop(b, () => (cur.parent ? retryChmod(cur.parent, repair, rm) : rm()))
          removed += 1
        }
        stack.pop()
      }
    }
  } catch (e) {
    if (e instanceof DestOverflowError && removed === 0 && maxDepth >= MAX_DEST_OPS / 2) {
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
  await scanDir(dir, depth > 0, async (name) => {
    takeOp(b)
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

async function drainQuarantines(ctx: ParentCtx, b: DestBudget, scan: DestBudget = b) {
  const [prefix, siblings]: [string, string[]] = [`.${ctx.leaf}.quarantine.`, []]
  let capped = false
  await scanDir(ctx.dir, true, async (name) => {
    if (scan.remaining <= 0) {
      return ((capped = true), false)
    }
    scan.remaining -= 1
    return (name.startsWith(prefix) && siblings.push(name), true)
  })
  if (siblings.length === 0) {
    return { remaining: 0, capped }
  }
  await ctx.check()
  let remaining = siblings.length
  for (const name of siblings.sort()) {
    if (b.remaining <= 0) {
      break
    }
    const [p, st] = [join(ctx.dir, name), await statOrNull(join(ctx.dir, name))]
    const rm = async () =>
      st && (isDir(st) ? removeDirIterative(p, b, true) : drop(b, () => unlink(p)))
    if (!(await rm().then(() => true, ignoreOverflow))) {
      break
    }
    remaining -= 1
  }
  return { remaining, capped }
}

async function withDestParent(
  root: string,
  segs: readonly string[],
  create: boolean,
  run: ParentRun
) {
  const p = { create, rejectLinks: true }
  const pin = await openPinnedSubdirectory(root, segs.slice(0, -1), p).catch((e: unknown) =>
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

async function quarantineInParent(ctx: ParentCtx, cleanup: boolean, b: DestBudget) {
  const { remaining, capped } = await drainQuarantines(ctx, b, b.remaining > 0 ? b : newBudget())
  if (capped || remaining >= MAX_QUARANTINE_SIBLINGS) {
    throw new Error(`Private skills quarantine limit reached: ${join(ctx.dir, ctx.leaf)}`)
  }
  const target = await resolveTargetDir(ctx, b)
  if (target) {
    const q = join(ctx.dir, `.${ctx.leaf}.quarantine.${qTag()}.${process.pid}.${randomUUID()}`)
    await rename(target, q)
    if (cleanup && b.remaining > 0) {
      await removeDirIterative(q, b, true).catch(ignoreOverflow)
    }
  }
}

export function removePrivateSkillDest(root: string, segs: readonly string[], b = newBudget()) {
  return withDestParent(root, segs, false, async (ctx) => {
    const target = await resolveTargetDir(ctx, b)
    let quarantined = false
    if (target) {
      await removeDirIterative(target, b, false).catch(async (e: unknown) => {
        if (e instanceof UnreclaimableQuarantineError) {
          throw e
        }
        quarantined = true
        await quarantineInParent(ctx, !(e instanceof DestOverflowError), b)
      })
    }
    if (!quarantined && b.remaining > 0) {
      await drainQuarantines(ctx, b)
    }
  })
}

async function writeAndSyncDest(t: SyncTarget, b: DestBudget, skip = false) {
  await withDestParent(t.root, t.segs, true, (ctx) => resolveTargetDir(ctx, b))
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

export async function syncPrivateSkillDest(
  root: string,
  segs: readonly string[],
  tree: SkillTree,
  read: SkillFileReader
) {
  const [target, b] = [{ root, segs, tree, read }, newBudget()]
  try {
    await writeAndSyncDest(target, b)
  } catch (e) {
    if (tree.truncated || e instanceof UnreclaimableQuarantineError) {
      throw e
    }
    await withDestParent(root, segs, false, (ctx) =>
      quarantineInParent(ctx, !(e instanceof DestOverflowError), b)
    )
    return writeAndSyncDest(target, b, true).catch(async (re: unknown) => {
      await removePrivateSkillDest(root, segs, b).catch(() => undefined)
      throw re
    })
  }
  if (b.remaining > 0) {
    await withDestParent(root, segs, false, (ctx) => drainQuarantines(ctx, b))
  }
}
