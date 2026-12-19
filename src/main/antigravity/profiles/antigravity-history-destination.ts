import { settleAllOrThrowFirst } from '../../../shared/concurrency/map-with-concurrency'
import { stat, mkdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'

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
  const validate = (dir: Awaited<ReturnType<typeof lstatIfPresent>>) => {
    if (
      dir &&
      (!dir.isDirectory() ||
        !owned(dir) ||
        sources.some((s) => s?.dev === dir.dev && s.ino === dir.ino))
    ) {
      throw new Error('Unsafe Antigravity destination')
    }
  }
  validate(await lstatIfPresent(dirname(target)))
  for (const name of roots) {
    validate(await lstatIfPresent(join(target, name)))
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
  slotDir: string,
  convId: string,
  brainIds: readonly string[]
): Promise<void> {
  const base = join(slotDir, 'conversations', `${convId}.db`)
  await settleAllOrThrowFirst([
    ...[...DB_SFX, '.migrating'].map((s) => rm(base + s, { force: true })),
    ...brainIds.map((id) => rm(join(slotDir, 'brain', id), { recursive: true, force: true }))
  ])
}
