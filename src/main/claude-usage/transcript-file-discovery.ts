import { claudeProfileHistoryDirs } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'

/** Prefer CLAUDE_CONFIG_DIR while retaining default-home history from before the override. */
export function claudeHostTranscriptDirs(): string[] {
  const defaultHome = join(homedir(), '.claude')
  const configHome = resolveAbsoluteDirOverride(process.env.CLAUDE_CONFIG_DIR, defaultHome)
  const homes = configHome === defaultHome ? [defaultHome] : [configHome, defaultHome]
  return homes.flatMap((home) => [join(home, 'projects'), join(home, 'transcripts')])
}

async function walkJsonlFiles(dirPath: string): Promise<string[]> {
  const entries = await readdir(dirPath, { withFileTypes: true }).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  })
  const files: string[] = []

  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name)
    if (entry.isDirectory()) {
      appendDiscoveredFiles(files, await walkJsonlFiles(fullPath))
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      files.push(fullPath)
    }
  }

  return files
}

function appendDiscoveredFiles(target: string[], source: readonly string[]): void {
  // Spreading large transcript directories into push() can exceed V8's argument limit.
  for (const filePath of source) {
    target.push(filePath)
  }
}

/** Resolved by the host process: a scan worker has no account router of its own. */
export function claudeProfileTranscriptDirs(): string[] {
  return [...claudeProfileHistoryDirs('projects'), ...claudeProfileHistoryDirs('transcripts')]
}

export async function listClaudeTranscriptFiles(
  profileDirs = claudeProfileTranscriptDirs()
): Promise<string[]> {
  const roots = new Set([...claudeHostTranscriptDirs(), ...profileDirs])
  const files = await Promise.all([...roots].map((root) => walkJsonlFiles(root)))
  return [...new Set(files.flat())].sort()
}
