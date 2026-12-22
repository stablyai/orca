import { settleAllOrThrowFirst } from '../../../shared/concurrency/map-with-concurrency'
import { stat, mkdir, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import * as paths from './antigravity-profile-paths'

export const isProfilePath = (path: string) =>
  isAbsolute(path) &&
  basename(dirname(path)) === paths.ANTIGRAVITY_PROFILES_DIR_NAME &&
  paths.isValidAntigravityAccountId(basename(path))
export const isProfileDestination = (path: string) =>
  isProfilePath(dirname(path)) || isProfilePath(dirname(dirname(path)))
const isExist = (e: unknown) =>
  typeof e === 'object' && e !== null && 'code' in e && e.code === 'EEXIST'
export async function prepareBrainDestination(
  dest: string,
  mode: 'replace' | 'exclusive' | 'preserve',
  attempt: number
): Promise<boolean> {
  if (mode === 'replace' || attempt > 0) {
    await rm(dest, { recursive: true, force: true })
  }
  return mode === 'replace'
    ? true
    : mkdir(dest, { mode: 0o700 }).then(
        () => true,
        (e) => (mode === 'preserve' && isExist(e) ? false : Promise.reject(e))
      )
}
const owned = (file: { uid: bigint }) => !process.getuid || Number(file.uid) === process.getuid()
export async function privateFile(path: string) {
  const file = await lstatIfPresent(path)
  if (file && (!file.isFile() || file.nlink !== 1n || !owned(file))) {
    throw new Error('Unsafe Antigravity file')
  }
  return file
}
export async function withHistoryDestination<T>(
  source: string,
  target: string,
  copy: (conversations: string, brain: string) => Promise<T>
) {
  const roots = ['', 'brain', 'conversations']
  const sources = await Promise.all(roots.map((name) => lstatIfPresent(join(source, name))))
  const validate = (d: Awaited<ReturnType<typeof lstatIfPresent>>) => {
    if (
      d &&
      (!d.isDirectory() || !owned(d) || sources.some((s) => s?.dev === d.dev && s.ino === d.ino))
    ) {
      throw new Error('Unsafe Antigravity destination')
    }
  }
  for (const path of [dirname(target), ...roots.map((name) => join(target, name))]) {
    validate(await lstatIfPresent(path))
  }
  const pins: NonNullable<Awaited<ReturnType<typeof openPinnedSubdirectory>>>[] = []
  try {
    for (const name of roots) {
      await mkdir(join(target, name), { recursive: true, mode: 0o700 })
      const pin = await openPinnedSubdirectory(
        dirname(target),
        [basename(target), ...(name ? [name] : [])],
        { create: false, rejectLinks: true }
      )
      if (!pin) {
        throw new Error('Missing Antigravity destination')
      }
      pins.push(pin)
      validate(await stat(pin.dirPath, { bigint: true }))
    }
    await Promise.all(pins.map((pin) => pin.assertStillContained()))
    return await copy(pins[2].dirPath, pins[1].dirPath)
  } finally {
    await Promise.all(pins.map((pin) => pin.close()))
  }
}
export const DB_SFX = ['', '-wal', '-shm', '-journal'] as const
export async function removeStagedMigrationFiles(
  slot: string,
  id: string,
  brains: readonly string[]
) {
  const base = join(slot, 'conversations', `${id}.db`)
  await settleAllOrThrowFirst([
    ...[...DB_SFX, '.migrating'].map((s) => rm(base + s, { force: true })),
    ...brains.map((b) => rm(join(slot, 'brain', b), { recursive: true, force: true }))
  ])
}
