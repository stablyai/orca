import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseWslUncPath, toLinuxPath } from '#shared/file-access/wsl-paths'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { isCodexGlobalInstructionsEntry } from './codex-home-path-resolution'

/** `isLink`: a link whose source can change, recorded so sync can tell it from the user's own. */
export type CopiedResourceMarker = { sourcePath: string; contentHash?: unknown; isLink?: boolean }

// Mark fallback copies so sync can refresh/remove them without touching user-created resources.
export function getResourceCopyMarkerPath(managedHomePath: string, entryName: string): string {
  return join(managedHomePath, '.orca-resource-copies', `${entryName}.json`)
}

export function markCopiedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string,
  { contents, isLink }: { contents?: Buffer; isLink?: boolean } = {}
): void {
  const markerPath = getResourceCopyMarkerPath(managedHomePath, entryName)
  mkdirSync(dirname(markerPath), { recursive: true })
  // Atomic: a truncated marker would pass the copy off as the user's own and freeze it.
  const marker: CopiedResourceMarker = {
    sourcePath,
    contentHash: contents && hashContents(contents),
    isLink
  }
  writeFileAtomically(markerPath, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 })
}

export function hashCopiedResourceContents(contents: Buffer): string {
  return createHash('sha256').update(contents).digest('hex')
}

function hashContents(contents: Buffer): string {
  return hashCopiedResourceContents(contents)
}

/** Markers from before hashes were recorded cannot rule an edit out. */
export function mayHoldUserEdits(marker: CopiedResourceMarker, contents: Buffer): boolean {
  return marker.contentHash !== hashContents(contents)
}

export function parseCopiedResourceMarker(text: string): CopiedResourceMarker | null {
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
    const target = lstatSync(targetPath)
    // Orca only copies a file here. Another kind is the user's, and reading a FIFO can block launch.
    const isCopy = isCodexGlobalInstructionsEntry(entryName)
      ? target.isFile()
      : !target.isSymbolicLink()
    return isCopy ? marker : null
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
