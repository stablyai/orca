import { settleAllOrThrowFirst } from '../../../shared/concurrency/map-with-concurrency'
import { copyPath } from '../../../shared/copy-path'
import { randomUUID } from 'node:crypto'
import { stat, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { lstatIfPresent as has } from '../../filesystem/merged-directory-link'
import { openPinnedSubdirectory as openPin } from '../antigravity-orca-home-config-sync'
import * as paths from './antigravity-profile-paths'

export const isProfilePath = (p: string) =>
  isAbsolute(p) &&
  basename(dirname(p)) === paths.ANTIGRAVITY_PROFILES_DIR_NAME &&
  paths.isValidAntigravityAccountId(basename(p))
export const isProfileDestination = (p: string) =>
  isProfilePath(dirname(p)) || isProfilePath(dirname(dirname(p)))
export const BUSY_ERR =
  'Antigravity conversation is changing in another process; try again in a moment.'
const CONFLICT = new Set(['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES'])
const [RM, M700] = [{ recursive: true, force: true }, { mode: 0o700 }]
const codeOf = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String(e.code) : '')
const rmQuiet = (p: string) => rm(p, RM).catch(() => {})
export const fail = (m: string): never => {
  throw new Error(m)
}
export type HistoryDestCtx = { conv: string; brain: string; created: string[] }
type Snap = () => Promise<string | null>
export async function preserveBrain(src: string, dest: string, snap: Snap, ok?: () => void) {
  const filter = async (p: string) => (ok?.(), !(await has(p))?.isSymbolicLink())
  for (let i = 0; i < 3; i++) {
    ok?.()
    const before = (await has(dest)) ? undefined : await snap()
    if (before === undefined || before === null) {
      return before === null && i > 0 ? fail(BUSY_ERR) : null
    }
    const stage = join(dirname(dest), `.orca-stage-${basename(dest)}-${randomUUID()}`)
    await mkdir(stage, M700)
    let owned = true
    try {
      await copyPath(src, stage, { ...RM, filter })
      if ((await snap()) === before) {
        const onErr = async (e: unknown) =>
          CONFLICT.has(codeOf(e)) && (await has(dest)) ? false : Promise.reject(e)
        const pub = () => rename(stage, dest).then(() => !(owned = false), onErr)
        return !(await has(dest)) && (await pub()) ? before : null
      }
    } finally {
      await (owned ? rmQuiet(stage) : undefined)
    }
  }
  return fail(BUSY_ERR)
}
export async function prepareBrain(dest: string, excl: boolean, i: number, created: string[]) {
  await (!excl || i > 0 ? rm(dest, RM) : undefined)
  if (excl) {
    await mkdir(dest, M700)
    created.push(...(i === 0 ? [dest] : []))
  }
}
const owned = (f: { uid: bigint }) => !process.getuid || Number(f.uid) === process.getuid()
export async function privateFile(path: string) {
  const f = await has(path)
  return f && (!f.isFile() || f.nlink !== 1n || !owned(f)) ? fail('Unsafe Antigravity file') : f
}
type CopyFn<T> = (ctx: HistoryDestCtx) => Promise<T>
export async function withHistoryDestination<T>(source: string, target: string, copy: CopyFn<T>) {
  const roots = ['', 'brain', 'conversations']
  const sources = await Promise.all(roots.map((n) => has(join(source, n))))
  const check = (d: Awaited<ReturnType<typeof has>>) => {
    const alias = d && sources.some((s) => s?.dev === d.dev && s.ino === d.ino)
    if (d && (!d.isDirectory() || !owned(d) || alias)) {
      fail('Unsafe Antigravity destination')
    }
  }
  for (const p of [dirname(target), ...roots.map((n) => join(target, n))]) {
    check(await has(p))
  }
  const pins: NonNullable<Awaited<ReturnType<typeof openPin>>>[] = []
  const created: string[] = []
  const opts = { create: false, rejectLinks: true }
  const [parent, base] = [dirname(target), basename(target)]
  try {
    for (const n of roots) {
      await mkdir(join(target, n), { recursive: true, mode: 0o700 })
      const pin =
        (await openPin(parent, n ? [base, n] : [base], opts)) ??
        fail('Missing Antigravity destination')
      pins.push(pin)
      check(await stat(pin.dirPath, { bigint: true }))
    }
    await Promise.all(pins.map((p) => p.assertStillContained()))
    return await copy({ conv: pins[2].dirPath, brain: pins[1].dirPath, created })
  } finally {
    await Promise.all(created.map(rmQuiet))
    await Promise.all(pins.map((p) => p.close()))
  }
}
export const DB_SFX = ['', '-wal', '-shm', '-journal'] as const
export const removeStagedMigrationFiles = (slot: string, id: string, brains: readonly string[]) => {
  const base = join(slot, 'conversations', `${id}.db`)
  return settleAllOrThrowFirst([
    ...[...DB_SFX, '.migrating'].map((s) => rm(base + s, { force: true })),
    ...brains.map((b) => rm(join(slot, 'brain', b), RM))
  ])
}
