import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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

const fail = (reason: string, code?: string): ExclusiveMoveProbeResult => ({
  supported: false,
  reason,
  code
})
const statReg = (p: string) =>
  lstat(p, { bigint: true }).then((i) =>
    i.isFile() && !i.isSymbolicLink() && i.nlink === 1n ? i : null
  )
const sameFile = async (p: string, dev: bigint, ino: bigint, bytes: Buffer) => {
  const i = await statReg(p)
  return Boolean(i && i.dev === dev && i.ino === ino && (await readFile(p)).equals(bytes))
}
const isRealDir = (i: { isDirectory: () => boolean; isSymbolicLink: () => boolean }) =>
  i.isDirectory() && !i.isSymbolicLink()

/** Verifies same-volume exclusive non-replacing move semantics inside a disposable 0700 dir. */
export async function probeExclusiveMoveCapability(
  options: ExclusiveMoveProbeOptions
): Promise<ExclusiveMoveProbeResult> {
  const dir = join(options.probeParentDir, `.orca-exmove-probe-${randomBytes(8).toString('hex')}`)
  let session: ExclusiveMoveSession | undefined
  try {
    const parent = await lstat(options.probeParentDir, { bigint: true })
    const sib = options.sameVolumeDir ? await lstat(options.sameVolumeDir, { bigint: true }) : null
    if (!isRealDir(parent) || (sib && !isRealDir(sib))) {
      return fail('probe directory is not a real directory')
    }
    if (sib && sib.dev !== parent.dev) {
      return fail('directories are on different volumes', 'EXDEV')
    }
    await mkdir(dir, { mode: 0o700 })
    if (process.platform !== 'win32') {
      await chmod(dir, 0o700)
    }
    const [srcA, dstOcc, dstAbs] = ['src-a', 'dst-occupied', 'dst-absent'].map((n) => join(dir, n))
    const [bA, bB] = [randomBytes(32), randomBytes(32)]
    await Promise.all([
      writeFile(srcA, bA, { mode: 0o600, flag: 'wx' }),
      writeFile(dstOcc, bB, { mode: 0o600, flag: 'wx' })
    ])
    const [stA, stB] = await Promise.all([statReg(srcA), statReg(dstOcc)])
    if (!stA || !stB || stA.dev !== parent.dev || stB.dev !== parent.dev || stA.ino === stB.ino) {
      return fail('probe files lack distinct same-volume identities')
    }
    session = await openExclusiveMoveSession({
      ...options,
      lockPath: join(dir, 'probe.lock'),
      paths: [srcA, dstOcc, dstAbs]
    })
    const col = await session.move(srcA, dstOcc)
    const intact =
      !col.ok &&
      col.kind === 'occupied' &&
      (await sameFile(srcA, stA.dev, stA.ino, bA)) &&
      (await sameFile(dstOcc, stB.dev, stB.ino, bB))
    if (!intact) {
      return fail('collision check failed', col.ok ? undefined : col.code)
    }
    const moved = await session.move(srcA, dstAbs)
    const gone = await lstat(srcA).then(
      () => false,
      (e: unknown) => errnoCodeOrUnknown(e) === 'ENOENT'
    )
    const ok =
      moved.ok &&
      gone &&
      (await sameFile(dstAbs, stA.dev, stA.ino, bA)) &&
      (await sameFile(dstOcc, stB.dev, stB.ino, bB))
    return ok ? { supported: true } : fail('absent move failed', moved.ok ? undefined : moved.code)
  } catch (e) {
    return e instanceof ExclusiveMoveSessionError
      ? fail(e.message, e.code ?? e.kind)
      : fail(String(e), errnoCodeOrUnknown(e))
  } finally {
    await session?.close().catch(() => {})
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
