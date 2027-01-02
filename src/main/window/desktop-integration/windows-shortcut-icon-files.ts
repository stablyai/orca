import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, win32 as win32Path } from 'node:path'

export const START_ICON_NAME =
  /^windows-icon-start-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.ico$/i

export async function hasPinnedStartIcon(iconDir: string): Promise<boolean> {
  const suffix = '.pinned'
  const entries = await readdir(iconDir, { withFileTypes: true }).catch(() => [])
  return entries.some(
    (entry) =>
      entry.name.endsWith(suffix) &&
      START_ICON_NAME.test(entry.name.slice(0, -suffix.length)) &&
      entry.isFile()
  )
}

export async function writeIconFile(filePath: string, ico: Buffer): Promise<void> {
  const stagingPath = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(stagingPath, ico, { flag: 'wx' })
    await rename(stagingPath, filePath)
  } catch (error) {
    await rm(stagingPath, { force: true }).catch(() => {})
    if (!(await readFile(filePath).catch(() => null))?.equals(ico)) {
      throw error
    }
  }
}

// The caller has already checked the link's directory, target and AppID.
export function managedStartPath(icon: string | undefined, iconDir: string): string | undefined {
  if (!icon) {
    return undefined
  }
  const name = win32Path.basename(icon)
  return START_ICON_NAME.test(name) ? join(iconDir, name) : undefined
}

export async function resolveStartIcon(
  iconDir: string,
  bytes: Buffer,
  current: string | undefined,
  pin: string,
  isCurrent: () => boolean
): Promise<string | undefined> {
  const matches = async (path: string) => {
    if (path.toLowerCase() === pin.toLowerCase()) {
      return false
    }
    const info = await lstat(path).catch(() => null)
    return (
      info?.isFile() &&
      info.nlink === 1 &&
      info.size === bytes.length &&
      !(await lstat(`${path}.pinned`).catch(
        (error: NodeJS.ErrnoException) => error.code !== 'ENOENT'
      )) &&
      (await readFile(path).catch(() => null))?.equals(bytes)
    )
  }
  const existing = managedStartPath(current, iconDir)
  if (existing && (await matches(existing))) {
    return existing
  }
  await mkdir(iconDir, { recursive: true })
  // Windows can retain old large icons by path. Reuse only identical, unpinned copies.
  for (const name of await readdir(iconDir)) {
    if (!isCurrent()) {
      return undefined
    }
    if (START_ICON_NAME.test(name) && (await matches(join(iconDir, name)))) {
      return join(iconDir, name)
    }
  }
  if (!isCurrent()) {
    return undefined
  }
  const path = join(iconDir, `windows-icon-start-${randomUUID()}.ico`)
  await writeIconFile(path, bytes)
  return path
}

export async function replaceShortcutIcon(
  stableIcon: string,
  bytes: Buffer,
  isCurrent: () => boolean
): Promise<boolean> {
  try {
    const info = await lstat(stableIcon).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
      return null
    })
    if (info && (!info.isFile() || info.nlink !== 1)) {
      console.warn('[app-icon] refusing to replace a shared or non-regular Windows icon')
      return false
    }
    const previous = await readFile(stableIcon).catch(() => null)
    if (isCurrent() && !previous?.equals(bytes)) {
      await mkdir(dirname(stableIcon), { recursive: true })
      // After an in-place change this path may retain an old large icon even after unpinning.
      if (START_ICON_NAME.test(basename(stableIcon))) {
        await writeFile(`${stableIcon}.pinned`, '', { flag: 'wx' }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== 'EEXIST') {
              throw error
            }
          }
        )
      }
      if (isCurrent()) {
        await writeIconFile(stableIcon, bytes)
      }
    }
    return isCurrent()
  } catch (error) {
    console.warn('[app-icon] keeping existing Windows shortcuts after icon write failure:', error)
    return false
  }
}
