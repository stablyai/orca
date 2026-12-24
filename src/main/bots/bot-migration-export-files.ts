// File-tree export helpers for Orca-to-Orca bot migration (strictly read-only).
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  BOT_MIGRATION_MAX_FILE_BYTES,
  BOT_MIGRATION_MAX_FILES,
  BOT_MIGRATION_MAX_TOTAL_BYTES,
  BOT_MIGRATION_ORCA_OWNED_FILES,
  type BotMigrationFile,
  type BotMigrationSecretRequirement,
  type BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import { redactBotText } from '../../shared/bots/bot-text-scan'
import {
  decodeTextFile,
  isWithinHome,
  REFUSED_BINARY_OR_LOG_FILE,
  REFUSED_FOLDER,
  REFUSED_SECRET_FILE,
  targetRelPosix,
  TEXT_FILE_EXTENSION
} from './bot-migration-file-safety'

export { isWithinHome }

export type ExportFileBudget = {
  totalBytes: number
  maxFileBytes?: number
}

export function addSecretRequirement(
  list: BotMigrationSecretRequirement[],
  entry: BotMigrationSecretRequirement
): void {
  if (entry.names.length > 0) {
    list.push(entry)
  }
}

export async function readSingleHomeFile(
  homeReal: string,
  relativePath: string,
  files: BotMigrationFile[],
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[],
  budget: ExportFileBudget
): Promise<string | null> {
  if (BOT_MIGRATION_ORCA_OWNED_FILES.has(relativePath)) {
    return null
  }
  const fullPath = join(homeReal, ...relativePath.split('/'))
  const info = await lstat(fullPath).catch(() => null)
  if (!info) {
    return null
  }
  const resolved = await realpath(fullPath).catch(() => null)
  if (!resolved || !isWithinHome(homeReal, resolved)) {
    if (info.isSymbolicLink()) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: 'symlink points outside the bot home'
      })
    }
    return null
  }
  const resolvedRel = targetRelPosix(homeReal, resolved)
  const resolvedBase = basename(resolved)
  if (BOT_MIGRATION_ORCA_OWNED_FILES.has(resolvedRel)) {
    return null
  }
  if (info.isSymbolicLink()) {
    if (REFUSED_SECRET_FILE.test(resolvedBase)) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: 'symlink target is an excluded credential or database file'
      })
      addSecretRequirement(secretsRequired, {
        scope: 'file',
        target: relativePath,
        names: [resolvedBase],
        note: 'Secret/credential file excluded from bundle; recreate manually on target if needed'
      })
      return null
    }
    if (REFUSED_BINARY_OR_LOG_FILE.test(resolvedBase)) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: 'symlink target is an excluded binary, archive, or log file'
      })
      return null
    }
  }
  if (files.length >= BOT_MIGRATION_MAX_FILES) {
    warnings.push({
      kind: 'file',
      name: relativePath,
      reason: `exceeds maximum file count (${BOT_MIGRATION_MAX_FILES})`
    })
    return null
  }
  const maxFileBytes = budget.maxFileBytes ?? BOT_MIGRATION_MAX_FILE_BYTES
  const handle = await open(resolved, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(
    () => null
  )
  if (!handle) {
    return null
  }
  let bytes: Buffer
  let executable = false
  try {
    const fdStat = await handle.stat()
    if (!fdStat.isFile()) {
      return null
    }
    if (fdStat.size > maxFileBytes) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: `file exceeds ${maxFileBytes} bytes (${fdStat.size} bytes)`
      })
      return null
    }
    if (budget.totalBytes + fdStat.size > BOT_MIGRATION_MAX_TOTAL_BYTES) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: 'bundle size limit reached'
      })
      return null
    }
    bytes = await handle.readFile()
    if (
      bytes.length > maxFileBytes ||
      budget.totalBytes + bytes.length > BOT_MIGRATION_MAX_TOTAL_BYTES
    ) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: 'bundle size limit reached'
      })
      return null
    }
    executable = process.platform !== 'win32' && (fdStat.mode & 0o111) !== 0
  } finally {
    await handle.close()
  }
  budget.totalBytes += bytes.length
  const decodedText = decodeTextFile(bytes)
  if (decodedText !== null) {
    const { text, leftOut } = redactBotText(decodedText.replace(/\r\n?/g, '\n'))
    if (leftOut > 0) {
      addSecretRequirement(secretsRequired, {
        scope: 'file',
        target: relativePath,
        names: [`${leftOut} redacted secret line${leftOut === 1 ? '' : 's'}`],
        note: 'Lines looking like secrets were redacted during export'
      })
    }
    files.push({
      path: relativePath,
      content: text,
      encoding: 'utf8',
      ...(executable ? { executable: true } : {})
    })
    return text
  }
  if (TEXT_FILE_EXTENSION.test(relativePath)) {
    warnings.push({
      kind: 'file',
      name: relativePath,
      reason: 'skipped unreadable non-UTF-8/UTF-16 text file to avoid copying unscanned content'
    })
    return null
  }
  files.push({
    path: relativePath,
    content: bytes.toString('base64'),
    encoding: 'base64',
    ...(executable ? { executable: true } : {})
  })
  return null
}

export async function walkHomeSubtree(
  homeReal: string,
  subDir: string,
  files: BotMigrationFile[],
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[],
  budget: ExportFileBudget,
  visitedDirs = new Set<string>()
): Promise<void> {
  const dirFull = join(homeReal, ...subDir.split('/'))
  const dirStat = await lstat(dirFull).catch(() => null)
  if (!dirStat) {
    return
  }
  const dirReal = await realpath(dirFull).catch(() => null)
  if (!dirReal || (!isWithinHome(homeReal, dirReal) && dirReal !== homeReal)) {
    warnings.push({
      kind: 'file',
      name: `${subDir}/`,
      reason: 'symlinked folder points outside the bot home'
    })
    return
  }
  if (visitedDirs.has(dirReal)) {
    return
  }
  visitedDirs.add(dirReal)
  const entries = await readdir(dirReal, { withFileTypes: true }).catch(() => [])
  entries.sort((left, right) => left.name.localeCompare(right.name, 'en-US'))
  for (const entry of entries) {
    const relPath = `${subDir}/${entry.name}`
    if (entry.isDirectory()) {
      if (REFUSED_FOLDER.test(entry.name)) {
        warnings.push({
          kind: 'file',
          name: `${relPath}/`,
          reason: 'excluded folder that may contain secrets, logs, or dependencies'
        })
        continue
      }
      await walkHomeSubtree(
        homeReal,
        relPath,
        files,
        secretsRequired,
        warnings,
        budget,
        visitedDirs
      )
      continue
    }
    if (entry.isSymbolicLink()) {
      const targetReal = await realpath(join(dirReal, entry.name)).catch(() => null)
      if (!targetReal || !isWithinHome(homeReal, targetReal)) {
        warnings.push({
          kind: 'file',
          name: relPath,
          reason: 'symlink points outside the bot home'
        })
        continue
      }
      const targetStat = await lstat(targetReal).catch(() => null)
      if (targetStat?.isDirectory()) {
        if (REFUSED_FOLDER.test(entry.name) || REFUSED_FOLDER.test(basename(targetReal))) {
          warnings.push({
            kind: 'file',
            name: `${relPath}/`,
            reason: 'excluded folder that may contain secrets, logs, or dependencies'
          })
          continue
        }
        await walkHomeSubtree(
          homeReal,
          relPath,
          files,
          secretsRequired,
          warnings,
          budget,
          visitedDirs
        )
        continue
      }
    }
    if (REFUSED_SECRET_FILE.test(entry.name)) {
      warnings.push({
        kind: 'file',
        name: relPath,
        reason: 'excluded file that may contain keys, credentials, or databases'
      })
      addSecretRequirement(secretsRequired, {
        scope: 'file',
        target: relPath,
        names: [entry.name],
        note: 'Secret/credential file excluded from bundle; recreate manually on target if needed'
      })
      continue
    }
    if (REFUSED_BINARY_OR_LOG_FILE.test(entry.name)) {
      warnings.push({
        kind: 'file',
        name: relPath,
        reason: 'excluded binary, archive, or log file'
      })
      continue
    }
    await readSingleHomeFile(homeReal, relPath, files, secretsRequired, warnings, budget)
  }
}
