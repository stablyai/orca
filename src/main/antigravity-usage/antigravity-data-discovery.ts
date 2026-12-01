import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  ANTIGRAVITY_ACP_HOME,
  ANTIGRAVITY_HISTORY_ROOTS
} from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type { AntigravityUsageProcessedFile } from './types'

function expandHome(inputPath: string, home: string): string {
  if (inputPath === '~') {
    return home
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(home, inputPath.slice(2))
  }
  return inputPath
}

async function canonicalPath(target: string): Promise<string> {
  try {
    return await realpath(target)
  } catch {
    return resolve(target)
  }
}

function pathDedupeKey(target: string): string {
  return process.platform === 'win32' ? target.toLowerCase() : target
}

function isPathInsideRoot(filePath: string, rootPath: string): boolean {
  const rel = relative(pathDedupeKey(rootPath), pathDedupeKey(filePath))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function discoverAntigravityDataRoots(options: {
  environment?: NodeJS.ProcessEnv
  additionalDataDirs?: readonly string[]
  overrideDataDirs?: readonly string[]
}): Promise<string[]> {
  const env = options.environment ?? process.env
  const home = homedir()
  const candidates: string[] = []

  if (options.overrideDataDirs && options.overrideDataDirs.length > 0) {
    candidates.push(...options.overrideDataDirs)
  } else {
    let backupCandidate: string | null = null
    const configured = env.ANTIGRAVITY_DATA_DIR?.split(',')
      .map((value) => value.trim())
      .filter(Boolean)
    if (configured && configured.length > 0) {
      candidates.push(...configured.map((value) => resolve(expandHome(value, home))))
    } else {
      const geminiHome = env.GEMINI_HOME?.trim()
        ? resolve(expandHome(env.GEMINI_HOME.trim(), home))
        : join(home, '.gemini')
      for (const rootName of [...ANTIGRAVITY_HISTORY_ROOTS, ANTIGRAVITY_ACP_HOME]) {
        candidates.push(join(geminiHome, rootName))
      }
      candidates.push(join(home, '.config', 'antigravity'))
      backupCandidate = join(geminiHome, 'antigravity-backup')
    }
    for (const extra of options.additionalDataDirs ?? []) {
      if (extra.trim()) {
        candidates.push(resolve(expandHome(extra.trim(), home)))
      }
    }
    // Keep backup last so live and managed additional roots always win per conversationId.
    if (backupCandidate) {
      candidates.push(backupCandidate)
    }
  }

  const seen = new Set<string>()
  const existingRoots: string[] = []
  for (const candidate of candidates) {
    const canonical = await canonicalPath(candidate)
    const key = pathDedupeKey(canonical)
    if (seen.has(key)) {
      continue
    }
    try {
      const info = await stat(canonical)
      if (info.isDirectory()) {
        seen.add(key)
        existingRoots.push(canonical)
      }
    } catch {
      // Missing root is normal for unused Antigravity surfaces.
    }
  }
  return existingRoots
}

async function statWal(dbPath: string): Promise<{ mtimeMs: number | null; size: number | null }> {
  try {
    const info = await stat(`${dbPath}-wal`)
    return info.isFile()
      ? { mtimeMs: info.mtimeMs, size: info.size }
      : { mtimeMs: null, size: null }
  } catch {
    return { mtimeMs: null, size: null }
  }
}

export async function discoverAntigravityUsageSources(
  dataRoots: readonly string[]
): Promise<AntigravityUsageProcessedFile[]> {
  const seenPaths = new Set<string>()
  const sources: AntigravityUsageProcessedFile[] = []

  for (const root of dataRoots) {
    const canonicalRoot = await canonicalPath(root)
    // 1. Conversation SQLite databases under `<root>/conversations/*.db`.
    const conversationsDir = join(canonicalRoot, 'conversations')
    try {
      const entries = await readdir(conversationsDir, { withFileTypes: true })
      entries.sort((left, right) => left.name.localeCompare(right.name))
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.db')) {
          continue
        }
        try {
          const filePath = await realpath(join(conversationsDir, entry.name))
          if (!isPathInsideRoot(filePath, canonicalRoot)) {
            continue
          }
          const fileKey = pathDedupeKey(filePath)
          if (seenPaths.has(fileKey)) {
            continue
          }
          const [fileStat, wal] = await Promise.all([stat(filePath), statWal(filePath)])
          if (!fileStat.isFile()) {
            continue
          }
          seenPaths.add(fileKey)
          sources.push({
            path: filePath,
            kind: 'db',
            conversationId: basename(entry.name, '.db'),
            mtimeMs: fileStat.mtimeMs,
            size: fileStat.size,
            walMtimeMs: wal.mtimeMs,
            walSize: wal.size
          })
        } catch {
          // Skip files that disappeared mid-discovery.
        }
      }
    } catch {
      // Root may contain only brain transcripts.
    }

    // 2. Plaintext transcripts under `<root>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`.
    const brainDir = join(canonicalRoot, 'brain')
    try {
      const brainEntries = await readdir(brainDir, { withFileTypes: true })
      brainEntries.sort((left, right) => left.name.localeCompare(right.name))
      for (const entry of brainEntries) {
        if (!entry.isDirectory()) {
          continue
        }
        const candidate = join(
          brainDir,
          entry.name,
          '.system_generated',
          'logs',
          'transcript.jsonl'
        )
        try {
          const fileStat = await stat(candidate)
          if (!fileStat.isFile()) {
            continue
          }
          const filePath = await realpath(candidate)
          if (!isPathInsideRoot(filePath, canonicalRoot)) {
            continue
          }
          const fileKey = pathDedupeKey(filePath)
          if (seenPaths.has(fileKey)) {
            continue
          }
          seenPaths.add(fileKey)
          sources.push({
            path: filePath,
            kind: 'transcript',
            conversationId: entry.name,
            mtimeMs: fileStat.mtimeMs,
            size: fileStat.size,
            walMtimeMs: null,
            walSize: null
          })
        } catch {
          // Many older brain directories do not carry transcript.jsonl.
        }
      }
    } catch {
      // Root may not have a brain directory.
    }
  }

  return sources
}
