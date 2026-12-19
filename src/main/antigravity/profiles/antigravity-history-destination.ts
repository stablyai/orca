import { stat, mkdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'

export async function privateFile(path: string) {
  const file = await lstatIfPresent(path)
  if (
    file &&
    (!file.isFile() ||
      file.nlink !== 1n ||
      (process.getuid && Number(file.uid) !== process.getuid()))
  ) {
    throw new Error('Unsafe Antigravity file')
  }
  return file
}

export async function withHistoryDestination<T>(
  source: string,
  target: string,
  copy: (conversations: string, brain: string) => Promise<T>
) {
  const parent = await lstatIfPresent(dirname(target))
  if (
    parent &&
    (!parent.isDirectory() || (process.getuid && Number(parent.uid) !== process.getuid()))
  ) {
    throw new Error('Unsafe Antigravity parent directory')
  }
  const roots = ['', 'brain', 'conversations']
  const sources = await Promise.all(roots.map((name) => lstatIfPresent(join(source, name))))
  const pins: NonNullable<Awaited<ReturnType<typeof openPinnedSubdirectory>>>[] = []
  try {
    for (const name of roots) {
      const path = join(target, name)
      await mkdir(path, { recursive: true, mode: 0o700 })
      const pin = await openPinnedSubdirectory(
        dirname(target),
        [basename(target), ...(name ? [name] : [])],
        { create: false, rejectLinks: true }
      )
      if (!pin) {
        throw new Error('Missing Antigravity destination')
      }
      pins.push(pin)
      const dir = await stat(pin.dirPath, { bigint: true })
      if (
        (process.getuid && Number(dir.uid) !== process.getuid()) ||
        sources.some((s) => s?.dev === dir.dev && s.ino === dir.ino)
      ) {
        throw new Error('Unsafe Antigravity destination')
      }
    }
    for (const pin of pins) {
      await pin.assertStillContained()
    }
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
  await Promise.all([
    ...DB_SFX.map((s) => rm(`${base}${s}`, { force: true }).catch(() => undefined)),
    rm(`${base}.migrating`, { force: true }).catch(() => undefined),
    ...brainIds.map((id) =>
      rm(join(slotDir, 'brain', id), { recursive: true, force: true }).catch(() => undefined)
    )
  ])
}
