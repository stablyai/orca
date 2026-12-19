import { createHash } from 'node:crypto'
import {
  type BigIntStats,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { copyFile, link, lstat, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

export function resourceCopyDirectory(home: string): string {
  return join(home, '.orca-resource-copies')
}

function profileMarker(file: string): string {
  return join(resourceCopyDirectory(dirname(file)), `${basename(file)}.copy`)
}

function absent(error: unknown): null {
  if (!isDefinitiveAbsence(error)) {
    throw error
  }
  return null
}

async function readProfileMarker(file: string, target?: BigIntStats): Promise<Buffer | null> {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
  const handle = await open(file, flags).catch(absent)
  if (!handle) {
    return null
  }
  try {
    const stat = await handle.stat({ bigint: true })
    return stat.isFile() && (!target || sameFile(stat, target)) ? await handle.readFile() : null
  } finally {
    await handle.close()
  }
}

function digest(contents: Buffer): string {
  return createHash('sha256').update(contents).digest('hex')
}

// Publish a second name for the completed copy. The marker and target then share an
// inode from the instant the target exists, even if Orca is killed during sync.
export async function publishProfileCopy(source: string, file: string): Promise<void> {
  const marker = profileMarker(file)
  await mkdir(dirname(marker), { recursive: true })
  await copyFile(source, marker, constants.COPYFILE_EXCL)
  const contents = await readProfileMarker(marker)
  if (contents === null) {
    throw new Error(`Could not read the completed profile copy: ${marker}`)
  }
  // An in-place edit changes both hard links, so ownership also needs an independent digest.
  await writeFile(`${marker}.sha256`, digest(contents), { flag: 'wx', mode: 0o600 })
  await link(marker, file)
}

export async function removeProfileMarker(file: string): Promise<void> {
  const marker = profileMarker(file)
  await unlink(marker).catch(absent)
  await unlink(`${marker}.sha256`).catch(absent)
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev
}

export async function isMirroredProfile(file: string, target?: BigIntStats): Promise<boolean> {
  const entry = target ?? (await lstat(file, { bigint: true }).catch(absent))
  if (!entry?.isFile()) {
    return false
  }
  const marker = profileMarker(file)
  const proof = await readProfileMarker(`${marker}.sha256`)
  if (proof === null) {
    return false
  }
  const contents = await readProfileMarker(marker, entry)
  return contents !== null && digest(contents) === proof.toString('utf8')
}

// Mark fallback copies so sync can refresh/remove them without touching user-created resources.
function getResourceCopyMarkerPath(managedHomePath: string, entryName: string): string {
  return join(resourceCopyDirectory(managedHomePath), `${entryName}.json`)
}

export function markCopiedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string
): void {
  const markerPath = getResourceCopyMarkerPath(managedHomePath, entryName)
  mkdirSync(dirname(markerPath), { recursive: true })
  writeFileSync(markerPath, `${JSON.stringify({ sourcePath }, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600
  })
}

function parseCopiedResourceSourcePath(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const sourcePath = 'sourcePath' in parsed ? parsed.sourcePath : null
    return typeof sourcePath === 'string' ? sourcePath : null
  } catch {
    return null
  }
}

function readCopiedResourceSourcePath(managedHomePath: string, entryName: string): string | null {
  try {
    return parseCopiedResourceSourcePath(
      readFileSync(getResourceCopyMarkerPath(managedHomePath, entryName), 'utf-8')
    )
  } catch {
    return null
  }
}

/** The source an Orca fallback copy mirrors; null when the entry is a link or the user's own. */
export async function readCopiedResourceSource(
  managedHomePath: string,
  entryName: string
): Promise<string | null> {
  const text = await readFile(getResourceCopyMarkerPath(managedHomePath, entryName), 'utf-8').catch(
    () => null
  )
  return text === null ? null : parseCopiedResourceSourcePath(text)
}

export function clearCopiedResourceMarker(managedHomePath: string, entryName: string): void {
  // Malformed marker directories must not block resource repair or Codex launch.
  rmSync(getResourceCopyMarkerPath(managedHomePath, entryName), {
    recursive: true,
    force: true
  })
}

export function targetIsOwnedFallbackCopy(
  targetPath: string,
  managedHomePath: string,
  entryName: string,
  sourcePath: string
): boolean {
  const recorded = readCopiedResourceSourcePath(managedHomePath, entryName)
  if (recorded === null || !isSameCopySource(recorded, sourcePath)) {
    return false
  }
  try {
    return existsSync(targetPath) && !lstatSync(targetPath).isSymbolicLink()
  } catch {
    return false
  }
}

// Copies a Windows-side pass made in a WSL home recorded the distro file by its \\wsl$ or drive spelling.
function isSameCopySource(recorded: string, sourcePath: string): boolean {
  if (recorded === sourcePath) {
    return true
  }
  return (
    process.platform !== 'win32' &&
    (parseWslUncPath(recorded)?.linuxPath ?? toLinuxPath(recorded)) === sourcePath
  )
}
