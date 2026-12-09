// File-tree and MCP tool export helpers for Orca-to-Orca bot migration (strictly read-only).
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import {
  BOT_MIGRATION_MAX_FILE_BYTES,
  BOT_MIGRATION_MAX_FILES,
  BOT_MIGRATION_MAX_TOTAL_BYTES,
  BOT_MIGRATION_ORCA_OWNED_FILES,
  sanitizeMigrationToolUrl,
  type BotMigrationFile,
  type BotMigrationSecretRequirement,
  type BotMigrationTool,
  type BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import { redactBotText } from '../../shared/bots/bot-text-scan'
import { botToolCredentialHeaderNames } from './bot-tool-credentials'
import { readRawBotToolsSnapshot } from './bot-tools-snapshot'

const REFUSED_SECRET_FILE =
  /^(\.env.*|auth\.json|(openclaw|clawdbot|moltbot)\.json|auth-profiles.*|.*\.(pem|key|p12|keychain|keychain-db|sqlite|db|db-wal|db-shm)|.*(secret|token|credential|password).*)$/i

const REFUSED_FOLDER =
  /^(credentials|devices|identity|sessions|vault|mcp-tokens|logs|sandboxes|codex-home|\.git|node_modules)$/i

export function isWithinHome(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function decodeUtf8Text(bytes: Buffer): string | null {
  if (bytes.includes(0)) {
    return null
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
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
  budget: { totalBytes: number }
): Promise<string | null> {
  if (BOT_MIGRATION_ORCA_OWNED_FILES.has(relativePath)) {
    return null
  }
  const fullPath = join(homeReal, ...relativePath.split('/'))
  const info = await lstat(fullPath).catch(() => null)
  if (!info) {
    return null
  }
  if (info.isSymbolicLink()) {
    const resolved = await realpath(fullPath).catch(() => null)
    if (!resolved || !isWithinHome(homeReal, resolved)) {
      warnings.push({
        kind: 'file',
        name: relativePath,
        reason: 'symlink points outside the bot home'
      })
      return null
    }
  }
  const realInfo = await lstat(await realpath(fullPath)).catch(() => null)
  if (!realInfo || !realInfo.isFile()) {
    return null
  }
  if (files.length >= BOT_MIGRATION_MAX_FILES) {
    warnings.push({
      kind: 'file',
      name: relativePath,
      reason: `exceeds maximum file count (${BOT_MIGRATION_MAX_FILES})`
    })
    return null
  }
  if (realInfo.size > BOT_MIGRATION_MAX_FILE_BYTES) {
    warnings.push({
      kind: 'file',
      name: relativePath,
      reason: `file exceeds ${BOT_MIGRATION_MAX_FILE_BYTES} bytes`
    })
    return null
  }
  if (budget.totalBytes + realInfo.size > BOT_MIGRATION_MAX_TOTAL_BYTES) {
    warnings.push({
      kind: 'file',
      name: relativePath,
      reason: 'bundle size limit reached'
    })
    return null
  }
  const bytes = await readFile(fullPath)
  budget.totalBytes += bytes.length
  const executable = process.platform !== 'win32' && (realInfo.mode & 0o111) !== 0
  const utf8 = decodeUtf8Text(bytes)
  if (utf8 !== null) {
    const { text, leftOut } = redactBotText(utf8.replace(/\r\n?/g, '\n'))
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
  budget: { totalBytes: number },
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
    await readSingleHomeFile(homeReal, relPath, files, secretsRequired, warnings, budget)
  }
}

export async function exportMigrationTools(
  homePath: string,
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[]
): Promise<BotMigrationTool[]> {
  const servers = (await readRawBotToolsSnapshot(homePath).catch(() => ({ servers: [] }))).servers
  const tools: BotMigrationTool[] = []
  for (const server of servers) {
    if ('url' in server) {
      const { url, strippedCredentialsOrQuery } = sanitizeMigrationToolUrl(server.url)
      const headerNames = [
        ...new Set(
          server.credential
            ? botToolCredentialHeaderNames(homePath, server.credential)
            : Object.keys(server.headers ?? {})
        )
      ].sort()
      if (strippedCredentialsOrQuery) {
        warnings.push({
          kind: 'tool',
          name: server.name,
          reason: 'stripped URL credentials or query parameters from MCP server URL'
        })
      }
      addSecretRequirement(secretsRequired, {
        scope: 'mcp-tool',
        target: server.name,
        names: headerNames,
        note: 'Re-enter HTTP header values or reconnect OAuth on target'
      })
      tools.push({
        kind: 'http',
        name: server.name,
        url,
        ...(server.transport ? { transport: server.transport } : {}),
        requiredHeaders: headerNames
      })
    } else {
      const requiredEnv = Object.keys(server.env ?? {}).sort()
      addSecretRequirement(secretsRequired, {
        scope: 'mcp-tool',
        target: server.name,
        names: requiredEnv,
        note: 'Re-enter MCP server environment variables on target'
      })
      let redactedArgs = 0
      const safeArgs = server.args.map((arg) => {
        const { text, leftOut } = redactBotText(arg)
        redactedArgs += leftOut
        return text
      })
      if (redactedArgs > 0) {
        addSecretRequirement(secretsRequired, {
          scope: 'mcp-tool',
          target: server.name,
          names: [`${redactedArgs} redacted CLI argument${redactedArgs === 1 ? '' : 's'}`],
          note: 'Secret-looking CLI arguments were redacted from MCP tool command args'
        })
      }
      tools.push({
        kind: 'command',
        name: server.name,
        command: server.command,
        args: safeArgs,
        requiredEnv
      })
    }
  }
  return tools
}
