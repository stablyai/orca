import { join } from 'node:path'
import { existsSync, lstatSync } from 'node:fs'
import { realpath, readdir, stat } from 'node:fs/promises'
import {
  getOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../codex/configuration/homes/codex-home-paths'
import { getCodexAccountHomeSessionDirectories } from '../codex/history/rollouts/codex-account-home-discovery'
import { listGuestCodexAccountHomes } from '../codex-accounts/managed-homes/guest-codex-account-homes'
import { getLegacyCopiedCodexSessionBridgeScanPreference } from '../codex/history/bridges/codex-session-bridge'
import { normalizeFsPath } from '../usage/worktree-attribution/usage-path-comparison'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

const YIELD_EVERY_DISCOVERY_ENTRIES = 100

export async function canonicalizePath(pathValue: string): Promise<string> {
  try {
    const resolved = await realpath(pathValue)
    return normalizeFsPath(resolved)
  } catch {
    return normalizeFsPath(pathValue)
  }
}

export async function yieldToEventLoop(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

async function walkJsonlFiles(
  dirPath: string,
  progress: { entriesVisited: number } = { entriesVisited: 0 }
): Promise<string[]> {
  const entries = await readdir(dirPath, { withFileTypes: true }).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  })
  const files: string[] = []

  for (const entry of entries) {
    progress.entriesVisited += 1
    if (progress.entriesVisited % YIELD_EVERY_DISCOVERY_ENTRIES === 0) {
      await yieldToEventLoop()
    }
    const fullPath = join(dirPath, entry.name)
    if (entry.isDirectory()) {
      appendDiscoveredFiles(files, await walkJsonlFiles(fullPath, progress))
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      files.push(fullPath)
    }
  }

  return files
}

function appendDiscoveredFiles(target: string[], source: readonly string[]): void {
  // Spreading large directory listings into push() can exceed V8's argument limit.
  for (const filePath of source) {
    target.push(filePath)
  }
}

export function getCodexSessionsDirectory(): string {
  // The primary runtime uses an Orca-owned home regardless of ambient CODEX_HOME.
  return join(getOrcaManagedCodexHomePath(), 'sessions')
}

const CODEX_SESSION_SUBDIRS = ['sessions', 'archived_sessions'] as const

function ownedSessionsDirectories(home: string): string[] {
  return CODEX_SESSION_SUBDIRS.flatMap((dirName) => {
    const dirPath = join(home, dirName)
    try {
      // Why: a redirected sessions root could make usage scan unrelated, unbounded trees.
      return lstatSync(dirPath).isDirectory() ? [dirPath] : []
    } catch {
      return []
    }
  })
}

export function getCodexSessionDirectories(): string[] {
  const managedHome = getOrcaManagedCodexHomePath()
  const systemHome = getSystemCodexHomePath()
  // Include runtime, system, account homes and archived_sessions to avoid undercounting usage.
  return [
    join(managedHome, 'sessions'),
    join(managedHome, 'archived_sessions'),
    join(systemHome, 'sessions'),
    join(systemHome, 'archived_sessions'),
    ...getCodexAccountHomeSessionDirectories(),
    // Homes a paired desktop's chosen Codex accounts run in on this host.
    ...listGuestCodexAccountHomes().flatMap(ownedSessionsDirectories)
  ].filter((dirPath, index, allDirPaths) => allDirPaths.indexOf(dirPath) === index)
}

function hasLegacyCopiedSessionBridgeMarkers(): boolean {
  return existsSync(join(getOrcaManagedCodexHomePath(), '.orca-session-copies'))
}

export async function listCodexSessionFiles(): Promise<string[]> {
  const files: string[] = []
  for (const dirPath of getCodexSessionDirectories()) {
    appendDiscoveredFiles(files, await walkJsonlFiles(dirPath))
  }
  return dedupeCodexSessionFileAliases(files, hasLegacyCopiedSessionBridgeMarkers())
}

async function dedupeCodexSessionFileAliases(
  files: string[],
  hasLegacyBridgeMarkers: boolean
): Promise<string[]> {
  const excludedAliases = new Set<string>()
  if (hasLegacyBridgeMarkers) {
    for (const [index, filePath] of files.entries()) {
      const legacyCopyBridge = getLegacyCopiedCodexSessionBridgeScanPreference(filePath)
      if ((index + 1) % YIELD_EVERY_DISCOVERY_ENTRIES === 0) {
        await yieldToEventLoop()
      }
      if (!legacyCopyBridge) {
        continue
      }
      if (legacyCopyBridge.sourceSkipBytes !== null) {
        continue
      }
      const excludedKey = await getPhysicalFileAliasKey(
        legacyCopyBridge.preferManagedCopy ? legacyCopyBridge.sourcePath : filePath
      )
      if (excludedKey) {
        excludedAliases.add(excludedKey)
      }
    }
  }

  const seenAliases = new Set<string>()
  const uniqueFiles: string[] = []
  for (const [index, filePath] of [...new Set(files)].sort().entries()) {
    const aliasKey = await getCodexSessionFileAliasKey(filePath)
    if (!aliasKey || excludedAliases.has(aliasKey) || seenAliases.has(aliasKey)) {
      continue
    }
    seenAliases.add(aliasKey)
    uniqueFiles.push(filePath)
    if ((index + 1) % YIELD_EVERY_DISCOVERY_ENTRIES === 0) {
      await yieldToEventLoop()
    }
  }
  return uniqueFiles
}

async function getCodexSessionFileAliasKey(filePath: string): Promise<string | null> {
  return getPhysicalFileAliasKey(filePath)
}

async function getPhysicalFileAliasKey(filePath: string): Promise<string | null> {
  try {
    // Windows file IDs can exceed the precision of JavaScript numbers.
    const fileStat = await stat(filePath, { bigint: true })
    if (fileStat.ino !== 0n) {
      return `${fileStat.dev}:${fileStat.ino}`
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
  }
  return `path:${await canonicalizePath(filePath)}`
}

export function getLegacySourceSkipBytesByPath(
  files: string[],
  hasLegacyBridgeMarkers = hasLegacyCopiedSessionBridgeMarkers()
): Map<string, number> {
  const sourceSkipBytesByPath = new Map<string, number>()
  if (!hasLegacyBridgeMarkers) {
    return sourceSkipBytesByPath
  }
  for (const filePath of files) {
    const legacyCopyBridge = getLegacyCopiedCodexSessionBridgeScanPreference(filePath)
    if (!legacyCopyBridge || legacyCopyBridge.sourceSkipBytes === null) {
      continue
    }
    const existing = sourceSkipBytesByPath.get(legacyCopyBridge.sourcePath) ?? 0
    sourceSkipBytesByPath.set(
      legacyCopyBridge.sourcePath,
      Math.max(existing, legacyCopyBridge.sourceSkipBytes)
    )
  }
  return sourceSkipBytesByPath
}
