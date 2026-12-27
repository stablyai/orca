import { claudeProfileHistoryDirs } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { defaultAgentHomeDir } from '#shared/app-profiles/app-profile-homes'
import { join } from 'node:path'
import { access, constants, readdir, realpath } from 'node:fs/promises'
import { isDescendantOrEqualExact } from '../filesystem/local-file-io/filesystem-path-containment'
import { listBackgroundRunUsageFiles } from '../usage/background-run-usage'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

const claudeProjectsDir = (): string =>
  join(defaultAgentHomeDir('CLAUDE_CONFIG_DIR', '.claude'), 'projects')
const claudeTranscriptsDir = (): string =>
  join(defaultAgentHomeDir('CLAUDE_CONFIG_DIR', '.claude'), 'transcripts')

async function walkJsonlFiles(dirPath: string, links?: string[]): Promise<string[]> {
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
    } else if (entry.isSymbolicLink()) {
      links?.push(fullPath)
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

async function isReadable(path: string): Promise<boolean> {
  return access(path, constants.R_OK).then(
    () => true,
    () => false
  )
}

/** Transcripts in linked project folders, except folders the scan already reads under a root. */
async function listLinkedProjectFiles(
  roots: readonly string[],
  links: readonly string[]
): Promise<string[]> {
  if (links.length === 0) {
    return []
  }
  const realPathOf = (path: string): Promise<string | null> => realpath(path).catch(() => null)
  const realRoots = (await Promise.all(roots.map(realPathOf))).filter((root) => root !== null)
  const seen = new Set<string>()
  const files: string[] = []
  for (const link of links) {
    const target = await realPathOf(link)
    if (
      !target ||
      seen.has(target) ||
      realRoots.some(
        (root) => isDescendantOrEqualExact(target, root) || isDescendantOrEqualExact(root, target)
      )
    ) {
      continue
    }
    seen.add(target)
    // Unreadable folders or files behind a link must not fail the whole scan.
    const linked = await walkJsonlFiles(link).catch(() => [])
    const readable = await Promise.all(linked.map(isReadable))
    appendDiscoveredFiles(
      files,
      linked.filter((_, index) => readable[index])
    )
  }
  return files
}

/** Resolved by the host process: a scan worker has no account router of its own. */
export function claudeProfileTranscriptDirs(): string[] {
  return [...claudeProfileHistoryDirs('projects'), ...claudeProfileHistoryDirs('transcripts')]
}

export async function listClaudeTranscriptFiles(
  profileDirs = claudeProfileTranscriptDirs()
): Promise<string[]> {
  const roots = [...new Set([claudeProjectsDir(), claudeTranscriptsDir(), ...profileDirs])]
  const links: string[][] = roots.map(() => [])
  const files = await Promise.all(roots.map((root, index) => walkJsonlFiles(root, links[index])))
  files.push(await listLinkedProjectFiles(roots, links.flat().sort()))
  files.push(await listBackgroundRunUsageFiles('claude'))
  return [...new Set(files.flat())].sort()
}
