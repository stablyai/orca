import { renameFileWithWindowsRetry } from '../../../../shared/file-write/windows-retry-file-operations'
import { observe } from '../codex-path-observation'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'

// Mark fallback copies so sync can refresh/remove them without touching user-created resources.
function getResourceCopyMarkerPath(managedHomePath: string, entryName: string): string {
  return join(managedHomePath, '.orca-resource-copies', `${entryName}.json`)
}

export function markCopiedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string | null,
  stage?: string
): void {
  const markerPath = getResourceCopyMarkerPath(managedHomePath, entryName)
  mkdirSync(dirname(markerPath), { recursive: true })
  writeFileAtomically(markerPath, `${JSON.stringify({ sourcePath, stage }, null, 2)}\n`, {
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
    const text = readFileSync(getResourceCopyMarkerPath(managedHomePath, entryName), 'utf8')
    if (text.includes('"stage"') && recoverResourceCopy(managedHomePath, entryName, text)) {
      return null
    }
    return parseCopiedResourceSourcePath(text)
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

function stageResourceCopy(home: string, entry: string): string {
  const stage = `.orca-copy-${randomUUID()}`
  markCopiedResource(home, entry, null, stage)
  return stage
}

// A surviving stage means the rename never published this copy.
export function recoverResourceCopy(home: string, entry: string, text?: string): boolean {
  let stage: unknown
  try {
    stage = JSON.parse(text ?? readFileSync(getResourceCopyMarkerPath(home, entry), 'utf8'))?.stage
  } catch {
    return false
  }
  if (typeof stage !== 'string' || !/^\.orca-copy-[0-9a-f-]{36}$/.test(stage)) {
    return false
  }
  const temporary = join(dirname(join(home, entry)), stage)
  try {
    lstatSync(temporary)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
  markCopiedResource(home, entry, null, stage)
  rmSync(temporary, { recursive: true, force: true })
  clearCopiedResourceMarker(home, entry)
  return true
}

export function copySystemCodexResourceAsOwnedFallback(
  sourcePath: string,
  targetPath: string,
  managedHomePath: string,
  entryName: string,
  symlinkError?: unknown
): void {
  let temporary: string | undefined
  try {
    const stage = stageResourceCopy(managedHomePath, entryName)
    temporary = join(dirname(targetPath), stage)
    cpSync(sourcePath, temporary, {
      recursive: true,
      force: false,
      errorOnExist: true,
      // Materialize symlinked instructions: WSL cannot use a copied host-side link.
      dereference: entryName === 'AGENTS.md'
    })
    markCopiedResource(managedHomePath, entryName, sourcePath, stage)
    if (
      !renameFileWithWindowsRetry(
        temporary,
        targetPath,
        () => observe(() => lstatSync(targetPath)).kind === 'absent'
      )
    ) {
      throw new Error('Codex resource changed during copy')
    }
    markCopiedResource(managedHomePath, entryName, sourcePath)
  } catch (copyError) {
    try {
      if (temporary) {
        recoverResourceCopy(managedHomePath, entryName)
      }
    } catch (cleanupError) {
      console.warn(
        '[codex-home] Failed to remove incomplete resource copy:',
        entryName,
        cleanupError
      )
    }
    console.warn(
      '[codex-home] Failed to mirror system Codex resource:',
      entryName,
      symlinkError ?? copyError
    )
  }
}
