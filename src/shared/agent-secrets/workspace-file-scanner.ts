/**
 * Workspace & `$HOME` credential discovery helpers for Hybrid Agent File Protection.
 */
import fs from 'node:fs'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CLI_VAULT_PROVIDER_SPECS } from '../cli-vault/cli-vault-providers'
import {
  evaluateFileProtectionPath,
  type FileProtectionRule,
  type HomeCredentialPathOption
} from './file-protection-rules'

export type SandboxHiddenEntry = {
  path: string
  isFile: boolean
}

export type WorkspaceProtectedFilesScan = {
  hardEntries: SandboxHiddenEntry[]
  softScrubFiles: string[]
  truncated: boolean
  omittedDirs: string[]
}

const EXTRA_SENSITIVE_HOME_SUBPATHS = ['.ssh', '.gnupg', '.netrc', '.npmrc']

const WORKSPACE_SCAN_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  'out',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.gradle',
  'Pods'
])

const MAX_SCAN_DEPTH = 6
const MAX_SCAN_ENTRIES = 2_500

export function isSafeRelativeHomeSubpath(subpath: string): boolean {
  if (!subpath || subpath.length > 256 || subpath.includes('\0') || subpath.includes('\\')) {
    return false
  }
  if (subpath.startsWith('/')) {
    return false
  }
  return subpath.split('/').every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
}

function knownHomeCredentialSubpaths(extraHomeSubpaths?: readonly string[]): string[] {
  const raw = new Set<string>()
  for (const spec of Object.values(CLI_VAULT_PROVIDER_SPECS)) {
    for (const sub of spec.homeCredentialSubpaths) {
      raw.add(sub)
    }
  }
  for (const sub of EXTRA_SENSITIVE_HOME_SUBPATHS) {
    raw.add(sub)
  }
  for (const sub of extraHomeSubpaths ?? []) {
    const trimmed = sub.trim()
    if (isSafeRelativeHomeSubpath(trimmed)) {
      raw.add(trimmed)
    }
  }
  return [...raw].sort()
}

export type CollectSensitiveCredentialOptions = {
  homeDir?: string
  orcaVaultDirs?: readonly string[]
  disabledHomeSubpaths?: readonly string[]
  extraHomeSubpaths?: readonly string[]
  onlyExisting?: boolean
}

function buildSensitiveCredentialCandidatePaths(
  options: CollectSensitiveCredentialOptions
): string[] {
  const homeDir = options.homeDir ?? os.homedir()
  const disabledSet = new Set(options.disabledHomeSubpaths ?? [])
  const raw = new Set<string>()
  for (const sub of knownHomeCredentialSubpaths(options.extraHomeSubpaths)) {
    if (!disabledSet.has(sub)) {
      raw.add(path.join(homeDir, ...sub.split('/')))
    }
  }
  for (const vaultDir of options.orcaVaultDirs ?? []) {
    if (vaultDir) {
      raw.add(path.resolve(vaultDir))
    }
  }
  return [...raw].sort()
}

/** Lists known `$HOME` credential subpaths with existence & enabled state for granular UI toggles. */
export async function collectHomeCredentialPathOptions(
  options: {
    homeDir?: string
    disabledHomeSubpaths?: readonly string[]
    extraHomeSubpaths?: readonly string[]
  } = {}
): Promise<HomeCredentialPathOption[]> {
  const homeDir = options.homeDir ?? os.homedir()
  const disabledSet = new Set(options.disabledHomeSubpaths ?? [])
  return Promise.all(
    knownHomeCredentialSubpaths(options.extraHomeSubpaths).map(
      async (subpath): Promise<HomeCredentialPathOption> => {
        const absPath = path.join(homeDir, ...subpath.split('/'))
        try {
          const st = await stat(absPath)
          return {
            subpath,
            absPath,
            isFile: st.isFile(),
            exists: st.isFile() || st.isDirectory(),
            enabled: !disabledSet.has(subpath)
          }
        } catch {
          return {
            subpath,
            absPath,
            isFile: subpath.endsWith('.netrc') || subpath.endsWith('.npmrc'),
            exists: false,
            enabled: !disabledSet.has(subpath)
          }
        }
      }
    )
  )
}

/** Synchronous variant of `collectSensitiveCredentialEntries` for supervised launch wrapping. */
export function collectSensitiveCredentialEntriesSync(
  options: CollectSensitiveCredentialOptions = {}
): SandboxHiddenEntry[] {
  const list = buildSensitiveCredentialCandidatePaths(options)
  if (options.onlyExisting === false) {
    return list.map((p) => ({
      path: p,
      isFile: p.endsWith('.netrc') || p.endsWith('.npmrc')
    }))
  }
  const entries: SandboxHiddenEntry[] = []
  for (const p of list) {
    try {
      const st = fs.statSync(p)
      if (st.isFile() || st.isDirectory()) {
        entries.push({ path: p, isFile: st.isFile() })
      }
    } catch {
      // Skip non-existent or inaccessible paths.
    }
  }
  return entries
}

/** Returns deduplicated existing credential entries with file vs directory metadata. */
export async function collectSensitiveCredentialEntries(
  options: CollectSensitiveCredentialOptions = {}
): Promise<SandboxHiddenEntry[]> {
  const list = buildSensitiveCredentialCandidatePaths(options)
  if (options.onlyExisting === false) {
    return list.map((p) => ({
      path: p,
      isFile: p.endsWith('.netrc') || p.endsWith('.npmrc')
    }))
  }
  const checks = await Promise.all(
    list.map(async (p): Promise<SandboxHiddenEntry | null> => {
      try {
        const st = await stat(p)
        return st.isFile() || st.isDirectory() ? { path: p, isFile: st.isFile() } : null
      } catch {
        return null
      }
    })
  )
  return checks.filter((entry): entry is SandboxHiddenEntry => entry !== null)
}

export async function collectSensitiveCredentialPaths(
  options: CollectSensitiveCredentialOptions = {}
): Promise<string[]> {
  const entries = await collectSensitiveCredentialEntries(options)
  return entries.map((e) => e.path)
}

/** Bounded synchronous scan of a workspace root against file protection rules. */
export function scanWorkspaceProtectedFilesSync(
  workspaceRoot: string,
  rules: readonly FileProtectionRule[]
): WorkspaceProtectedFilesScan {
  const hardEntries: SandboxHiddenEntry[] = []
  const softScrubFiles: string[] = []
  const omittedDirs: string[] = []
  let truncated = false
  const activeRules = rules.filter((r) => r.enabled)
  if (!workspaceRoot || activeRules.length === 0) {
    return { hardEntries, softScrubFiles, truncated, omittedDirs }
  }
  const rootAbs = path.resolve(workspaceRoot)
  let visited = 0

  const walk = (dir: string, relPrefix: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH || visited >= MAX_SCAN_ENTRIES) {
      truncated = true
      omittedDirs.push(dir)
      return
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (visited >= MAX_SCAN_ENTRIES) {
        truncated = true
        omittedDirs.push(dir)
        return
      }
      visited += 1
      const name = entry.name
      if (entry.isDirectory()) {
        if (!WORKSPACE_SCAN_SKIP_DIRS.has(name)) {
          walk(path.join(dir, name), relPrefix ? `${relPrefix}/${name}` : name, depth + 1)
        }
        continue
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue
      }
      const relPath = relPrefix ? `${relPrefix}/${name}` : name
      const match = evaluateFileProtectionPath(relPath, activeRules)
      if (!match || match.mode === 'allow') {
        continue
      }
      const absPath = path.join(dir, name)
      if (match.mode === 'hard') {
        hardEntries.push({ path: absPath, isFile: true })
      } else if (match.mode === 'soft-scrub' && entry.isFile()) {
        softScrubFiles.push(absPath)
      }
    }
  }

  walk(rootAbs, '', 0)
  return { hardEntries, softScrubFiles, truncated, omittedDirs: [...new Set(omittedDirs)] }
}
