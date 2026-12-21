import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  ExclusiveMoveSessionError,
  openExclusiveMoveSession,
  type ExclusiveMoveSession
} from './exclusive-move-helper'

export type ExclusiveMoveProbeOptions = {
  probeParentDir: string
  sameVolumeDir?: string
  signal?: AbortSignal
  commandTimeoutMs?: number
  program?: string
  spawn?: PipedProcessSpawner
}
export type ExclusiveMoveProbeResult =
  | { supported: true }
  | { supported: false; reason: string; code?: string }

const fail = (reason: string, code?: string) => ({ supported: false as const, reason, code })
const idKey = (st: { dev: bigint; ino: bigint }) => `${st.dev}:${st.ino}`
const sameFile = async (p: string, st: { dev: bigint; ino: bigint }, bytes: Buffer) => {
  const i = await fs.lstat(p, { bigint: true })
  const reg = i.isFile() && !i.isSymbolicLink() && i.nlink === 1n
  return reg && i.dev === st.dev && i.ino === st.ino && (await fs.readFile(p)).equals(bytes)
}

export async function probeExclusiveMoveCapability(
  opts: ExclusiveMoveProbeOptions
): Promise<ExclusiveMoveProbeResult> {
  const { probeParentDir: pDir, sameVolumeDir: sDir } = opts
  const dir = join(pDir, `.orca-exmove-probe-${randomBytes(8).toString('hex')}`)
  const files = ['src-a', 'dst-occupied', 'dst-absent', 'probe.lock'].map((n) => join(dir, n))
  const [srcA, dstOcc, dstAbs, lockPath] = files
  const owned = new Set<string>()
  let session: ExclusiveMoveSession | undefined
  let createdDir = false
  let cleanErr: unknown
  const createOwned = async (p: string, data?: Buffer) => {
    const fh = await fs.open(p, 'wx', 0o600)
    try {
      const st = await fh.stat({ bigint: true })
      owned.add(idKey(st))
      await (data && fh.writeFile(data))
      return st
    } finally {
      await fh.close()
    }
  }
  const run = async (): Promise<ExclusiveMoveProbeResult> => {
    const parent = await fs.lstat(pDir, { bigint: true })
    const sib = sDir ? await fs.lstat(sDir, { bigint: true }) : null
    const isDir = (i: typeof parent) => i.isDirectory() && !i.isSymbolicLink()
    if (!isDir(parent) || (sib && !isDir(sib))) {
      return fail('probe directory is not a real directory')
    }
    if (sib && sib.dev !== parent.dev) {
      return fail('directories are on different volumes', 'EXDEV')
    }
    await fs.mkdir(dir, { mode: 0o700 })
    createdDir = true
    if (process.platform !== 'win32') {
      await fs.chmod(dir, 0o700)
    }
    const [bA, bB] = [randomBytes(32), randomBytes(32)]
    const settled = await Promise.allSettled([
      createOwned(lockPath),
      createOwned(srcA, bA),
      createOwned(dstOcc, bB)
    ])
    const stats = settled.map((r) => {
      if (r.status === 'rejected') {
        throw r.reason
      }
      return r.value
    })
    const [, stA, stB] = stats
    const ok3 =
      new Set(stats.map((s) => s.ino)).size === 3 &&
      stats.every((s) => s.isFile() && s.dev === parent.dev && s.nlink === 1n)
    if (!ok3 || !stA || !stB) {
      return fail('probe files lack distinct same-volume identities')
    }
    session = await openExclusiveMoveSession({ ...opts, lockPath, paths: [srcA, dstOcc, dstAbs] })
    const col = await session.move(srcA, dstOcc)
    const intact =
      !col.ok &&
      col.kind === 'occupied' &&
      (await sameFile(srcA, stA, bA)) &&
      (await sameFile(dstOcc, stB, bB))
    if (!intact) {
      return fail('collision check failed', col.ok ? undefined : col.code)
    }
    const moved = await session.move(srcA, dstAbs)
    const gone = (await fs.lstat(srcA).catch((e: unknown) => errnoCodeOrUnknown(e))) === 'ENOENT'
    const ok =
      moved.ok && gone && (await sameFile(dstAbs, stA, bA)) && (await sameFile(dstOcc, stB, bB))
    return ok ? { supported: true } : fail('absent move failed', moved.ok ? undefined : moved.code)
  }
  let res: ExclusiveMoveProbeResult
  try {
    res = await run()
  } catch (e) {
    res =
      e instanceof ExclusiveMoveSessionError
        ? fail(e.message, e.code ?? e.kind)
        : fail(String(e), errnoCodeOrUnknown(e))
  } finally {
    await session?.close().catch(() => {})
    if (createdDir) {
      const drop = (op: Promise<void>) =>
        op.catch((e: unknown) => {
          cleanErr = errnoCodeOrUnknown(e) === 'ENOENT' ? cleanErr : (cleanErr ?? e)
        })
      const unlinkOwned = async (p: string) => {
        const st = await fs.lstat(p, { bigint: true })
        if (st.isFile() && !st.isSymbolicLink() && owned.has(idKey(st))) {
          await fs.unlink(p)
        }
      }
      await Promise.all(files.map((f) => drop(unlinkOwned(f))))
      await drop(fs.rmdir(dir))
    }
  }
  const code = cleanErr ? errnoCodeOrUnknown(cleanErr) : undefined
  return !code
    ? res
    : res.supported
      ? fail('probe cleanup failed', code)
      : fail(`${res.reason}; cleanup (${code})`, res.code ?? code)
}
