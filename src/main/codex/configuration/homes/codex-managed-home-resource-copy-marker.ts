import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'

export type CopiedResourceMarker = { sourcePath: string; contentHash?: unknown; isLink?: boolean }

// Mark fallback copies so sync can refresh/remove them without touching user-created resources.
function getResourceCopyMarkerPath(managedHomePath: string, entryName: string): string {
  return join(managedHomePath, '.orca-resource-copies', `${entryName}.json`)
}

export function markCopiedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string,
  contents?: Buffer
): void {
  writeResourceMarker(managedHomePath, entryName, {
    sourcePath,
    contentHash: contents && hashContents(contents)
  })
}

/** Records a link whose source can change, so sync can retire it without claiming the user's own. */
export function markLinkedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string
): void {
  writeResourceMarker(managedHomePath, entryName, { sourcePath, isLink: true })
}

function writeResourceMarker(
  managedHomePath: string,
  entryName: string,
  marker: CopiedResourceMarker
): void {
  const markerPath = getResourceCopyMarkerPath(managedHomePath, entryName)
  mkdirSync(dirname(markerPath), { recursive: true })
  // Atomic: a truncated marker would pass the copy off as the user's own and freeze it.
  writeFileAtomically(markerPath, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 })
}

function hashContents(contents: Buffer): string {
  return createHash('sha256').update(contents).digest('hex')
}

/** Markers from before hashes were recorded cannot rule an edit out. */
export function mayHoldUserEdits(marker: CopiedResourceMarker, contents: Buffer): boolean {
  return marker.contentHash !== hashContents(contents)
}

function parseCopiedResourceMarker(text: string): CopiedResourceMarker | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const sourcePath = 'sourcePath' in parsed ? parsed.sourcePath : null
    return typeof sourcePath === 'string'
      ? {
          sourcePath,
          contentHash: 'contentHash' in parsed ? parsed.contentHash : undefined,
          isLink: 'isLink' in parsed && parsed.isLink === true
        }
      : null
  } catch {
    return null
  }
}

export function readCopiedResourceMarker(
  managedHomePath: string,
  entryName: string
): CopiedResourceMarker | null {
  try {
    return parseCopiedResourceMarker(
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
  return text === null ? null : (parseCopiedResourceMarker(text)?.sourcePath ?? null)
}

export function clearCopiedResourceMarker(managedHomePath: string, entryName: string): void {
  // Malformed marker directories must not block resource repair or Codex launch.
  rmSync(getResourceCopyMarkerPath(managedHomePath, entryName), {
    recursive: true,
    force: true
  })
}

/** The marker of a fallback copy Orca made at `targetPath`; null when the entry is not one. */
export function readFallbackCopyMarker(
  targetPath: string,
  managedHomePath: string,
  entryName: string,
  sourcePath: string
): CopiedResourceMarker | null {
  const marker = readCopiedResourceMarker(managedHomePath, entryName)
  // A file where Orca left a link is the user's: an editor or the user replaced the link.
  if (marker === null || marker.isLink || !isSameCopySource(marker.sourcePath, sourcePath)) {
    return null
  }
  try {
    return existsSync(targetPath) && !lstatSync(targetPath).isSymbolicLink() ? marker : null
  } catch {
    return null
  }
}

// Copies a Windows-side pass made in a WSL home recorded the distro file by its \\wsl$ or drive spelling.
export function isSameCopySource(recorded: string, sourcePath: string): boolean {
  if (recorded === sourcePath) {
    return true
  }
  return (
    process.platform !== 'win32' &&
    (parseWslUncPath(recorded)?.linuxPath ?? toLinuxPath(recorded)) === sourcePath
  )
}
