import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { resolveGitDir } from '../../source-control/resolve-git-dir'

export async function detectSparseCheckout(
  worktreePath: string,
  // WSL writes guest-spelled gitdir pointers that require the caller's distro for Windows I/O.
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<boolean> {
  // Filesystem probes avoid a Git subprocess per worktree on each poll.
  try {
    return await isSparseCheckoutGitDir(await resolveGitDir(worktreePath, options))
  } catch {
    return false
  }
}

/** The same answer from the worktree's Git directory alone, without touching its checkout. */
export async function isSparseCheckoutGitDir(gitDir: string): Promise<boolean> {
  try {
    const stats = await stat(join(gitDir, 'info', 'sparse-checkout'))
    if (!stats.isFile() || stats.size === 0) {
      return false
    }
    // Disable retains the pattern file; confirm core.sparseCheckout through direct config reads.
    return (await readGitDirConfigFlag(gitDir, 'core', 'sparsecheckout')) ?? false
  } catch {
    return false
  }
}

/** Linked gitdirs point to the shared common dir; missing/unreadable pointers fall back to this gitdir. */
export async function resolveGitCommonDir(gitDir: string): Promise<string> {
  try {
    const raw = (await readFile(join(gitDir, 'commondir'), 'utf-8')).trim()
    if (raw.length > 0) {
      return isAbsolute(raw) ? raw : resolve(gitDir, raw)
    }
  } catch {
    // Best effort: no readable commondir pointer.
  }
  return gitDir
}

/**
 * O(1) repo-level precheck: when the shared `<commonDir>/config` exists and enables neither
 * `core.sparseCheckout` nor `extensions.worktreeConfig`, sparse checkout is off
 * for every worktree sharing that common directory. Returns `false` (do not skip) on any missing
 * or unreadable config so callers fall back to per-worktree probing.
 */
export async function isRepoSparseCheckoutDisabled(
  repoPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<boolean> {
  try {
    const gitDir = await resolveGitDir(repoPath, options)
    const commonDir = await resolveGitCommonDir(gitDir)
    const sharedConfig = await readGitConfigText(join(commonDir, 'config'))
    if (sharedConfig.length === 0) {
      return false
    }
    return (
      parseGitConfigFlag(sharedConfig, 'extensions', 'worktreeconfig') !== true &&
      parseCoreSparseCheckoutFlag(sharedConfig) !== true
    )
  } catch {
    return false
  }
}

/**
 * True when a worktree created from `repoPath` would not be sparse: `git worktree add`
 * inherits the source worktree's effective sparse setting, so a sparse sibling must not
 * disqualify a full source. Fail-closed on missing/unreadable shared config.
 */
export async function isWorktreeSparseCheckoutDisabled(
  repoPath: string,
  options: Pick<GitRuntimeOptions, 'wslDistro'> = {}
): Promise<boolean> {
  try {
    const gitDir = await resolveGitDir(repoPath, options)
    const commonDir = await resolveGitCommonDir(gitDir)
    const sharedConfig = await readGitConfigText(join(commonDir, 'config'))
    if (sharedConfig.length === 0) {
      return false
    }
    return (await readGitDirConfigFlag(gitDir, 'core', 'sparsecheckout')) !== true
  } catch {
    return false
  }
}

// Worktree config overrides shared config only while extensions.worktreeConfig is enabled.
export async function readGitDirConfigFlag(
  gitDir: string,
  section: string,
  key: string
): Promise<boolean | undefined> {
  const commonDir = await resolveGitCommonDir(gitDir)
  const sharedConfig = await readGitConfigText(join(commonDir, 'config'))
  const sharedFlag = parseGitConfigFlag(sharedConfig, section, key)
  // Stale worktree config must not override a disabled extensions.worktreeConfig setting.
  if (parseGitConfigFlag(sharedConfig, 'extensions', 'worktreeconfig') !== true) {
    return sharedFlag
  }
  const worktreeConfig = await readGitConfigText(join(gitDir, 'config.worktree'))
  return parseGitConfigFlag(worktreeConfig, section, key) ?? sharedFlag
}

async function readGitConfigText(configPath: string): Promise<string> {
  try {
    return await readFile(configPath, 'utf-8')
  } catch {
    return ''
  }
}

export function parseCoreSparseCheckoutFlag(configContent: string): boolean | undefined {
  return parseGitConfigFlag(configContent, 'core', 'sparsecheckout')
}

// Headers can share a line with one assignment; its value extends to end of line.
const GIT_CONFIG_SECTION_HEADER = /^\[\s*([A-Za-z0-9.-]+)(\s+"(?:[^"\\]|\\.)*")?\s*\]/
const GIT_CONFIG_ASSIGNMENT = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/

// `section` and `key` must be lowercase: git config names are case-insensitive.
export function parseGitConfigFlag(
  configContent: string,
  section: string,
  key: string
): boolean | undefined {
  let inSection = false
  let value: boolean | undefined
  for (const rawLine of configContent.split('\n')) {
    let rest = rawLine.trim()
    if (!inSection && !rest.startsWith('[')) {
      continue
    }
    if (rest.includes('#') || rest.includes(';')) {
      rest = stripGitConfigComment(rest).trimEnd()
    }
    for (
      let header = rest.match(GIT_CONFIG_SECTION_HEADER);
      header;
      header = rest.match(GIT_CONFIG_SECTION_HEADER)
    ) {
      inSection = header[1].toLowerCase() === section && header[2] === undefined
      rest = rest.slice(header[0].length).trim()
    }
    if (!inSection || rest.length === 0) {
      continue
    }
    const assignment = rest.match(GIT_CONFIG_ASSIGNMENT)
    if (!assignment || assignment[1].toLowerCase() !== key) {
      continue
    }
    value = parseGitConfigBoolean(assignment[2])
  }
  return value
}

function stripGitConfigComment(line: string): string {
  let inQuotes = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"' && line[index - 1] !== '\\') {
      inQuotes = !inQuotes
    } else if ((char === '#' || char === ';') && !inQuotes) {
      return line.slice(0, index)
    }
  }
  return line
}

// Valueless booleans are true; explicit values accept Git's true/yes/on/1 forms.
function parseGitConfigBoolean(raw: string | undefined): boolean {
  if (raw === undefined) {
    return true
  }
  const value = raw
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .toLowerCase()
  return value === 'true' || value === 'yes' || value === 'on' || value === '1'
}
