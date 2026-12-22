import { homedir } from 'node:os'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { settleAllOrThrowFirst } from '../../../shared/concurrency/map-with-concurrency'
import { isSafeAntigravityConversationId as valid } from '../antigravity-brain-paths'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { realpath, stat, mkdir, rename, rm, readFile } from 'node:fs/promises'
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
const CONFLICT = new Set(['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES'])
const RM = { recursive: true, force: true }
const codeOf = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String(e.code) : '')
export const fail = (m: string): never => {
  throw new Error(m)
}
export const writeMarker = (path: string, data: string) =>
  writeFileDurable(durableWriteTempPath(path), path, data, 0o600)
export type HistoryDestCtx = { conv: string; brain: string }
export async function preserveBrain(dest: string, copy: (path: string) => Promise<boolean>) {
  const stage = join(dirname(dest), `.orca-stage-${basename(dest)}`)
  await rm(stage, RM)
  try {
    if ((await copy(stage)) && !(await has(dest))) {
      await rename(stage, dest)
    }
  } catch (e) {
    if (!CONFLICT.has(codeOf(e)) || !(await has(dest))) {
      throw e
    }
  } finally {
    await rm(stage, RM)
  }
}
async function publishFork<T>(ctx: HistoryDestCtx, ids: string[], copy: CopyFn<T>) {
  const { conv, brain } = ctx
  const db = join(conv, `${ids[0]}.db`)
  const marker = `${db}.fork`
  const recover = async () => {
    if (!(await privateFile(marker))) {
      return
    }
    const names = (await readFile(marker, 'utf8')).split('\n')
    if (names[0] !== ids[0] || !names.every(valid)) {
      fail('Invalid Antigravity fork record')
    }
    const committed = await has(db)
    if (!committed) {
      await settleAllOrThrowFirst(names.map((id) => rm(join(brain, id), RM)))
    }
    await rm(marker)
    return committed
  }
  if (await recover()) {
    return
  }
  for (const path of [db, ...ids.map((id) => join(brain, id))]) {
    if (await has(path)) {
      fail('Antigravity fork already exists')
    }
  }
  await writeMarker(marker, ids.join('\n'))
  return copy(ctx).finally(recover)
}
const owned = (f: { uid: bigint }) => !process.getuid || Number(f.uid) === process.getuid()
export async function privateFile(path: string) {
  const f = await has(path)
  return f && (!f.isFile() || f.nlink !== 1n || !owned(f)) ? fail('Unsafe Antigravity file') : f
}
type CopyFn<T> = (ctx: HistoryDestCtx) => Promise<T>
export async function withHistoryDestination<T>(
  source: string,
  target: string,
  fork: string[] | undefined,
  copy: CopyFn<T>
) {
  const roots = ['', 'brain', 'conversations']
  const sources = await Promise.all(roots.map((n) => has(join(source, n))))
  const check = (d: Awaited<ReturnType<typeof has>>) => {
    const alias = d && sources.some((s) => s?.dev === d.dev && s.ino === d.ino)
    if (d && (!d.isDirectory() || !owned(d) || alias)) {
      fail('Unsafe Antigravity destination')
    }
  }
  const shared =
    agyProfileRoutingEnabled() && target === join(homedir(), '.gemini', 'antigravity-cli')
  const parent = shared
    ? await realpath(dirname(target)).catch(() => dirname(target))
    : dirname(target)
  check(await has(parent))
  const folders: { name: string; folder: string; linked: boolean }[] = []
  for (const name of roots) {
    const path = join(target, name)
    const entry = await has(path)
    const linked = Boolean(shared && name && entry?.isSymbolicLink())
    const folder = linked ? await realpath(path) : path
    check(linked ? await has(folder) : entry)
    folders.push({ name, folder, linked })
  }
  const pins: NonNullable<Awaited<ReturnType<typeof openPin>>>[] = []
  const opts = { create: false, rejectLinks: true }
  const base = basename(target)
  try {
    for (const { name, folder, linked } of folders) {
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const pin =
        (await (linked
          ? openPin(dirname(folder), [basename(folder)], opts)
          : openPin(parent, name ? [base, name] : [base], opts))) ??
        fail('Missing Antigravity destination')
      pins.push(pin)
      check(await stat(pin.dirPath, { bigint: true }))
    }
    await Promise.all(pins.map((p) => p.assertStillContained()))
    const ctx = { conv: pins[2].dirPath, brain: pins[1].dirPath }
    return await (fork ? publishFork(ctx, fork, copy) : copy(ctx))
  } finally {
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
