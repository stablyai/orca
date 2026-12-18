// Safe recursive home-folder export, path/symlink/secret validation, and destination install.
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import {
  BOT_MIGRATION_MAX_HOME_FILE_BYTES,
  BOT_MIGRATION_MAX_HOME_FILES,
  BOT_MIGRATION_MAX_TOTAL_HOME_BYTES,
  classifyBotHomeMigrationPath,
  type BotMigrationHomeFileEntry
} from '../../../shared/bots/bot-migration'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { localBotHomeFilesystem, writeBotHome } from '../bot-home'
import { linkBotOwnSkills } from '../bot-own-skills'

export type CollectedBotHomeFile = {
  entry: BotMigrationHomeFileEntry
  absolutePath: string
}

export type BotHomeMigrationScanResult = {
  files: CollectedBotHomeFile[]
  unsafeEntries: { relativePath: string; reason: string }[]
  skippedEntries: string[]
  totalBytes: number
}

function toPosixRelative(rootDir: string, targetPath: string): string {
  return relative(rootDir, targetPath).split(sep).join('/')
}

function mcpConfigHasSecrets(bytes: Buffer): boolean {
  try {
    const parsed: unknown = JSON.parse(bytes.toString('utf8'))
    const visit = (val: unknown): boolean => {
      if (Array.isArray(val)) {
        return val.some(visit)
      }
      if (val === null || typeof val !== 'object') {
        return false
      }
      for (const [k, v] of Object.entries(val)) {
        const key = k.toLowerCase()
        if (
          (key === 'headers' ||
            key === 'env' ||
            key.includes('secret') ||
            key.includes('token') ||
            key.includes('apikey')) &&
          v !== null &&
          v !== undefined &&
          (typeof v === 'string'
            ? v.trim().length > 0
            : typeof v === 'object' && Object.keys(v).length > 0)
        ) {
          return true
        }
        if (visit(v)) {
          return true
        }
      }
      return false
    }
    return visit(parsed)
  } catch {
    return true
  }
}

/** Walks `homeDir` using `lstat`, isolating safe files vs host-regenerated skips vs unsafe rejections. */
export async function scanBotHomeForMigration(
  homeDir: string
): Promise<BotHomeMigrationScanResult> {
  const rootStat = await lstat(homeDir)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Bot home folder is not a real directory (symlinks and junctions are refused).')
  }
  const canonicalRoot = await realpath(homeDir)

  const files: CollectedBotHomeFile[] = []
  const unsafeEntries: { relativePath: string; reason: string }[] = []
  const skippedEntries: string[] = []
  let totalBytes = 0

  async function walk(currentDir: string): Promise<void> {
    const names = (await readdir(currentDir)).sort()
    for (const name of names) {
      const candidate = join(currentDir, name)
      const relPosix = toPosixRelative(homeDir, candidate)
      const classification = classifyBotHomeMigrationPath(relPosix)

      if (classification.kind === 'skip-regenerated') {
        skippedEntries.push(relPosix)
        continue
      }

      const info = await lstat(candidate)
      if (info.isSymbolicLink()) {
        unsafeEntries.push({
          relativePath: relPosix,
          reason: `Symlinks and junctions are not permitted in a moved bot home: "${relPosix}".`
        })
        continue
      }

      if (info.isDirectory()) {
        if (classification.kind === 'reject-unsafe') {
          unsafeEntries.push({ relativePath: relPosix, reason: classification.reason })
          continue
        }
        const resolved = await realpath(candidate)
        if (!isPathInsideOrEqual(canonicalRoot, resolved)) {
          unsafeEntries.push({
            relativePath: relPosix,
            reason: `Directory escapes bot home root: "${relPosix}".`
          })
          continue
        }
        await walk(candidate)
        continue
      }

      if (!info.isFile()) {
        unsafeEntries.push({
          relativePath: relPosix,
          reason: `Non-regular file (socket, FIFO, or device) refused: "${relPosix}".`
        })
        continue
      }

      if (classification.kind === 'reject-unsafe') {
        unsafeEntries.push({ relativePath: relPosix, reason: classification.reason })
        continue
      }

      if (files.length >= BOT_MIGRATION_MAX_HOME_FILES) {
        throw new Error(`Bot home exceeds ${BOT_MIGRATION_MAX_HOME_FILES} files limit.`)
      }
      if (info.size > BOT_MIGRATION_MAX_HOME_FILE_BYTES) {
        throw new Error(
          `Bot home file "${relPosix}" exceeds ${BOT_MIGRATION_MAX_HOME_FILE_BYTES} bytes limit.`
        )
      }
      totalBytes += info.size
      if (totalBytes > BOT_MIGRATION_MAX_TOTAL_HOME_BYTES) {
        throw new Error(`Bot home exceeds ${BOT_MIGRATION_MAX_TOTAL_HOME_BYTES} total bytes limit.`)
      }

      const resolved = await realpath(candidate)
      if (!isPathInsideOrEqual(canonicalRoot, resolved)) {
        unsafeEntries.push({
          relativePath: relPosix,
          reason: `File resolves outside bot home root: "${relPosix}".`
        })
        continue
      }

      const bytes = await readFile(candidate)
      if (
        classification.normalizedPath.split('/').at(-1)?.toLowerCase() === '.mcp.json' &&
        mcpConfigHasSecrets(bytes)
      ) {
        unsafeEntries.push({
          relativePath: relPosix,
          reason: `Credential-bearing MCP config "${relPosix}" cannot be moved across computers.`
        })
        continue
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      files.push({
        entry: {
          relativePath: classification.normalizedPath,
          bytes: bytes.length,
          sha256,
          mtimeMs: Math.trunc(info.mtimeMs)
        },
        absolutePath: candidate
      })
    }
  }

  await walk(homeDir)
  return { files, unsafeEntries, skippedEntries, totalBytes }
}

/** Validates manifest home file entries on destination before staging or installing anything. */
export function validateManifestHomeEntries(entries: readonly BotMigrationHomeFileEntry[]): void {
  if (entries.length > BOT_MIGRATION_MAX_HOME_FILES) {
    throw new Error(`Too many bot home files (${entries.length}).`)
  }
  const seen = new Set<string>()
  let totalBytes = 0
  for (const entry of entries) {
    const verdict = classifyBotHomeMigrationPath(entry.relativePath)
    if (verdict.kind !== 'allow') {
      throw new Error(
        verdict.kind === 'reject-unsafe'
          ? verdict.reason
          : `Unexpected host-managed entry "${entry.relativePath}" in migration manifest.`
      )
    }
    if (seen.has(verdict.normalizedPath)) {
      throw new Error(`Duplicate relative path "${verdict.normalizedPath}" in migration manifest.`)
    }
    seen.add(verdict.normalizedPath)
    if (entry.bytes > BOT_MIGRATION_MAX_HOME_FILE_BYTES) {
      throw new Error(`File "${verdict.normalizedPath}" exceeds single-file byte limit.`)
    }
    totalBytes += entry.bytes
    if (totalBytes > BOT_MIGRATION_MAX_TOTAL_HOME_BYTES) {
      throw new Error('Bot home payload exceeds maximum total size limit.')
    }
  }
}

/** Installs verified staged files into `destinationHomeDir` and regenerates host-owned home files. */
export async function installVerifiedBotHomeFiles(args: {
  stagedFiles: readonly { relativePath: string; bytes: Buffer; sha256: string }[]
  destinationHomeDir: string
  destinationBot: Bot
}): Promise<void> {
  const { stagedFiles, destinationHomeDir, destinationBot } = args
  await mkdir(destinationHomeDir, { recursive: true })
  const destStat = await lstat(destinationHomeDir)
  if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
    throw new Error('Destination bot home folder is not a real directory.')
  }
  const canonicalDest = await realpath(destinationHomeDir)
  const writtenInodes = new Set<string>()

  for (const item of stagedFiles) {
    const verdict = classifyBotHomeMigrationPath(item.relativePath)
    if (verdict.kind !== 'allow') {
      throw new Error(`Refusing to install unsafe path "${item.relativePath}".`)
    }
    const actualSha = createHash('sha256').update(item.bytes).digest('hex')
    if (actualSha !== item.sha256) {
      throw new Error(`Checksum mismatch installing "${verdict.normalizedPath}".`)
    }
    const targetPath = resolve(canonicalDest, ...verdict.normalizedPath.split('/'))
    if (!isPathInsideOrEqual(canonicalDest, targetPath) || targetPath === canonicalDest) {
      throw new Error(`Destination path escapes bot home folder: "${verdict.normalizedPath}".`)
    }
    // Verify no parent segment inside home became a symlink before writing.
    const parentDir = dirname(targetPath)
    await mkdir(parentDir, { recursive: true })
    const parentReal = await realpath(parentDir)
    if (!isPathInsideOrEqual(canonicalDest, parentReal)) {
      throw new Error(`Parent directory escapes bot home root: "${verdict.normalizedPath}".`)
    }
    const existingInfo = await stat(targetPath).catch(() => null)
    if (existingInfo) {
      const existingLstat = await lstat(targetPath)
      if (existingLstat.isSymbolicLink()) {
        throw new Error(`Target path is a symlink: "${verdict.normalizedPath}".`)
      }
      const existingKey = `${existingLstat.dev}:${existingLstat.ino}`
      if (writtenInodes.has(existingKey)) {
        throw new Error(
          `Destination filesystem has a filename case collision at "${verdict.normalizedPath}".`
        )
      }
    }
    await writeFileDurable(durableWriteTempPath(targetPath), targetPath, item.bytes)
    const writtenStat = await lstat(targetPath)
    writtenInodes.add(`${writtenStat.dev}:${writtenStat.ino}`)
  }

  // Regenerate AGENTS.md, CLAUDE.md, and bot.json from destination metadata; writeBotHome preserves existing SOUL.md/MEMORY.md.
  await writeBotHome(localBotHomeFilesystem, destinationHomeDir, destinationBot)
  await linkBotOwnSkills(destinationHomeDir, { agent: destinationBot.agent })
}
