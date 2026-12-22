import { digestFileContent } from '../../../filesystem/file-content-observation'
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'

// A recorded link must still point at its original source. A copied instruction must still match its digest.
function getResourceCopyMarkerPath(managedHomePath: string, entryName: string): string {
  return join(managedHomePath, '.orca-resource-copies', `${entryName}.json`)
}

export function markCopiedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string,
  ownership?: { link: true } | { digest: string }
): void {
  const markerPath = getResourceCopyMarkerPath(managedHomePath, entryName)
  mkdirSync(dirname(markerPath), { recursive: true })
  writeFileSync(markerPath, `${JSON.stringify({ sourcePath, ...ownership }, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600
  })
}

type Marker = { sourcePath: string; link: boolean; digest?: string }

export function linkTargetsMatch(actualTarget: string, expectedTarget: string): boolean {
  const normalize = (target: string) =>
    process.platform === 'win32' ? target.replace(/^\\\\\?\\/, '').toLowerCase() : target
  return normalize(actualTarget) === normalize(expectedTarget)
}

function parseMarker(text: string): Marker | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const sourcePath = 'sourcePath' in parsed ? parsed.sourcePath : null
    return typeof sourcePath === 'string'
      ? {
          sourcePath,
          link: 'link' in parsed && parsed.link === true,
          digest:
            'digest' in parsed && typeof parsed.digest === 'string' ? parsed.digest : undefined
        }
      : null
  } catch {
    return null
  }
}

export function readResourceMarker(managedHomePath: string, entryName: string): Marker | null {
  try {
    return parseMarker(readFileSync(getResourceCopyMarkerPath(managedHomePath, entryName), 'utf-8'))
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
  const marker = text === null ? null : parseMarker(text)
  return marker && !marker.link ? marker.sourcePath : null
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
  const recorded = readResourceMarker(managedHomePath, entryName)
  if (!recorded || recorded.link) {
    return false
  }
  try {
    const stat = lstatSync(targetPath)
    if (recorded.digest && entryName === 'AGENTS.md') {
      return stat.isFile() && digestFileContent(readFileSync(targetPath)) === recorded.digest
    }
    return !stat.isSymbolicLink() && isSameCopySource(recorded.sourcePath, sourcePath)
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
