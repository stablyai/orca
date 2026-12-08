import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync
} from 'node:fs'
import { dirname, extname, join, parse, relative } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'

type LegacySessionConflict = { legacyFilePath: string; runtimeFilePath: string; accountId: string }

export type LegacySessionMigrationInput = {
  managedAccountsRoot: string
  managedHomes: readonly string[]
  runtimeHomePath: string
  diagnosticsPath: string
}

export type LegacySessionMigrationCallbacks = {
  onProgress?: () => void
  onConflictCreated?: (path: string) => void
}

/**
 * Copies every legacy managed account's sessions into the shared runtime home, then preserves any
 * conflicting files beside the runtime copies. Runs off main in a heavy worker.
 */
export function runLegacySessionMigration(
  input: LegacySessionMigrationInput,
  callbacks: LegacySessionMigrationCallbacks = {}
): void {
  const conflicts: LegacySessionConflict[] = []
  for (const managedHomePath of input.managedHomes) {
    const accountId = parse(relative(input.managedAccountsRoot, managedHomePath)).dir.split(
      /[\\/]/
    )[0]
    if (accountId) {
      migrateLegacySessions(
        managedHomePath,
        accountId,
        input.runtimeHomePath,
        conflicts,
        callbacks.onProgress
      )
    }
  }
  preserveLegacySessionConflicts(conflicts, input.diagnosticsPath, callbacks)
}

function migrateLegacySessions(
  managedHomePath: string,
  accountId: string,
  runtimeHomePath: string,
  conflicts: LegacySessionConflict[],
  onProgress?: () => void
): void {
  const legacySessionsRoot = join(managedHomePath, 'sessions')
  if (!existsSync(legacySessionsRoot)) {
    return
  }

  const runtimeSessionsRoot = join(runtimeHomePath, 'sessions')
  mkdirSync(runtimeSessionsRoot, { recursive: true })
  for (const legacyFilePath of listFilesRecursively(legacySessionsRoot)) {
    onProgress?.()
    const relativePath = relative(legacySessionsRoot, legacyFilePath)
    const runtimeFilePath = join(runtimeSessionsRoot, relativePath)
    mkdirSync(dirname(runtimeFilePath), { recursive: true })
    let legacyContents: Buffer | null = null
    const readLegacy = (): Buffer => (legacyContents ??= readFileSync(legacyFilePath))
    if (
      copyLegacyFileWithoutOverwrite(legacyFilePath, runtimeFilePath, readLegacy) === 'conflict'
    ) {
      conflicts.push({ legacyFilePath, runtimeFilePath, accountId })
    }
  }
}

// All or none: a failure removes the copies this pass made, so failing passes never pile copies
// up. Codex never writes these names, and each was created exclusively by this pass.
function preserveLegacySessionConflicts(
  conflicts: readonly LegacySessionConflict[],
  diagnosticsPath: string,
  callbacks: LegacySessionMigrationCallbacks
): void {
  const created: { conflict: LegacySessionConflict; path: string }[] = []
  try {
    for (const conflict of conflicts) {
      callbacks.onProgress?.()
      const preserved = preserveLegacySessionConflict(conflict)
      if (preserved.copied) {
        callbacks.onConflictCreated?.(preserved.path)
        created.push({ conflict, path: preserved.path })
      }
    }
  } catch (error) {
    for (const { path } of created) {
      rmSync(path, { force: true })
    }
    throw error
  }
  for (const { conflict, path } of created) {
    appendMigrationDiagnostic(diagnosticsPath, {
      type: 'session-conflict',
      accountId: conflict.accountId,
      runtimeFilePath: conflict.runtimeFilePath,
      preservedPath: path
    })
  }
}

function preserveLegacySessionConflict(conflict: LegacySessionConflict): {
  path: string
  copied: boolean
} {
  const { legacyFilePath, runtimeFilePath, accountId } = conflict
  let legacyContents: Buffer | null = null
  const readLegacy = (): Buffer => (legacyContents ??= readFileSync(legacyFilePath))
  for (let attempt = 0; ; attempt++) {
    const path = getPreservedLegacySessionPath(runtimeFilePath, accountId, attempt)
    const result = copyLegacyFileWithoutOverwrite(legacyFilePath, path, readLegacy)
    if (result !== 'conflict') {
      return { path, copied: result === 'copied' }
    }
  }
}

/** Exclusive create never replaces or writes through a name, even one that appears after a check. */
function copyLegacyFileWithoutOverwrite(
  legacyFilePath: string,
  targetPath: string,
  readLegacy: () => Buffer
): 'copied' | 'identical' | 'conflict' {
  try {
    copyFileSync(legacyFilePath, targetPath, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    return 'copied'
  } catch (error) {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  }
  const legacyContents = readLegacy()
  try {
    // A link there is not a copy of its own, whatever it reaches.
    return lstatSync(targetPath).isFile() && readFileSync(targetPath).equals(legacyContents)
      ? 'identical'
      : 'conflict'
  } catch {
    // A dangling link or directory at this name still occupies it.
    return 'conflict'
  }
}

function listFilesRecursively(rootPath: string): string[] {
  const stat = statSync(rootPath)
  if (!stat.isDirectory()) {
    return [rootPath]
  }

  const files: string[] = []
  for (const entry of readdirSync(rootPath, { withFileTypes: true })) {
    const childPath = join(rootPath, entry.name)
    if (entry.isDirectory()) {
      appendListedFiles(files, listFilesRecursively(childPath))
      continue
    }
    if (entry.isFile()) {
      files.push(childPath)
    }
  }
  return files.sort()
}

function appendListedFiles(target: string[], source: readonly string[]): void {
  // Avoid V8's argument limit for directories too large to append with spread.
  for (const filePath of source) {
    target.push(filePath)
  }
}

function getPreservedLegacySessionPath(
  runtimeFilePath: string,
  accountId: string,
  attempt: number
): string {
  const extension = extname(runtimeFilePath)
  const basename = runtimeFilePath.slice(0, runtimeFilePath.length - extension.length)
  const suffix = attempt === 0 ? '' : `-${attempt}`
  return `${basename}.orca-legacy-${accountId}${suffix}${extension}`
}

function appendMigrationDiagnostic(diagnosticsPath: string, record: Record<string, string>): void {
  try {
    appendFileSync(diagnosticsPath, `${JSON.stringify(record)}\n`, { encoding: 'utf-8' })
  } catch (error) {
    // Diagnostic failures must not abort migration after the session has been preserved.
    console.warn('[codex-runtime-home] Failed to append migration diagnostic:', error)
  }
}
