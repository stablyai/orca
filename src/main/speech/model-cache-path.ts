import { createHash } from 'node:crypto'
import { access, mkdir, readdir, rename, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { copyPath } from '../../shared/copy-path'

export type SpeechModelCacheDir = {
  modelsDir: string
  migrationSourceDir: string | null
}

const WINDOWS_SAFE_CACHE_HASH_LENGTH = 16

function hasNonAsciiCharacters(value: string): boolean {
  for (const character of value) {
    if (character.charCodeAt(0) > 0x7f) {
      return true
    }
  }
  return false
}

function getWindowsAsciiSharedDataRoots(): string[] {
  const publicDir = process.env.PUBLIC
  const systemDriveProgramData = process.env.SystemDrive
    ? `${process.env.SystemDrive}\\ProgramData`
    : undefined
  const candidates = [
    process.env.PROGRAMDATA,
    process.env.ProgramData,
    process.env.ALLUSERSPROFILE,
    process.env.PUBLIC ? join(process.env.PUBLIC, 'Documents') : undefined,
    publicDir,
    systemDriveProgramData,
    'C:\\ProgramData'
  ]
  const roots: string[] = []
  for (const candidate of candidates) {
    if (!candidate || hasNonAsciiCharacters(candidate) || roots.includes(candidate)) {
      continue
    }
    roots.push(candidate)
  }
  return roots
}

export function getSpeechModelCacheDirCandidates(
  requestedModelsDir: string
): SpeechModelCacheDir[] {
  if (process.platform !== 'win32' || !hasNonAsciiCharacters(requestedModelsDir)) {
    return [{ modelsDir: requestedModelsDir, migrationSourceDir: null }]
  }

  const requestedModelsDirHash = createHash('sha256')
    .update(resolve(requestedModelsDir))
    .digest('hex')
    .slice(0, WINDOWS_SAFE_CACHE_HASH_LENGTH)
  const candidates = getWindowsAsciiSharedDataRoots()
    .map((root) => join(root, 'Orca', 'speech-models', requestedModelsDirHash))
    .filter((modelsDir) => !hasNonAsciiCharacters(modelsDir))
    .map((modelsDir) => ({ modelsDir, migrationSourceDir: requestedModelsDir }))

  // Native speech libraries may open paths with ANSI Windows APIs; retain the requested path if shared caches fail.
  return [...candidates, { modelsDir: requestedModelsDir, migrationSourceDir: null }]
}

async function copyMissingCacheEntry(sourcePath: string, targetPath: string): Promise<void> {
  const sourceStat = await stat(sourcePath)
  if (sourceStat.isDirectory()) {
    await mkdir(targetPath, { recursive: true })
    for (const entry of await readdir(sourcePath, { withFileTypes: true })) {
      await copyMissingCacheEntry(join(sourcePath, entry.name), join(targetPath, entry.name))
    }
    return
  }

  try {
    await access(targetPath)
    return
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }

  // Atomic promotion prevents interrupted copies from passing existence-only validation.
  const tempPath = `${targetPath}.partial`
  await copyPath(sourcePath, tempPath, { force: true })
  await rename(tempPath, targetPath)
}

/** Keep the background copy serial, but let a requested model move ahead of unrelated files. */
export function migrateSpeechModelCacheIfNeeded(
  sourceDir: string | null,
  targetDir: string
): ((modelId: string) => Promise<void>) | undefined {
  if (!sourceDir || resolve(sourceDir) === resolve(targetDir)) {
    return
  }

  const entries = new Map<string, () => Promise<void>>()
  const warn = (error: unknown): void =>
    console.warn('[speech] Failed to migrate speech model cache to ASCII path:', error)
  const indexed = readdir(sourceDir).then(
    (names) => {
      for (const name of names) {
        let copy: Promise<void> | undefined
        entries.set(
          name.toLowerCase(),
          () =>
            (copy ??= copyMissingCacheEntry(join(sourceDir, name), join(targetDir, name)).catch(
              warn
            ))
        )
      }
    },
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        warn(error)
      }
    }
  )
  void indexed.then(async () => {
    for (const copy of entries.values()) {
      await copy()
    }
    entries.clear()
  })
  return async (modelId) => {
    await indexed
    const id = modelId.toLowerCase()
    for (const entry of [id, `${id}.partial`, `${id}.previous`, `${id}.tar.bz2`]) {
      await entries.get(entry)?.()
    }
  }
}
