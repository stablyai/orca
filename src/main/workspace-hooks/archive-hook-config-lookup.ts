import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import type { OrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { orcaYamlPath } from './hooks'

const MAX_CACHED_ORCA_YAML_ENTRIES = 128

type CachedOrcaYamlHooks = {
  fingerprint: string
  hooks: OrcaHooks | null
}

const cachedOrcaYamlHooks = new Map<string, CachedOrcaYamlHooks>()
const inFlightOrcaYamlLoads = new Map<string, Promise<OrcaHooks | null>>()

function orcaYamlStatFingerprint(fileStats: Stats): string {
  return `${fileStats.mtimeMs}:${fileStats.ctimeMs}:${fileStats.size}:${fileStats.ino}`
}

function rememberOrcaYamlHooks(yamlPath: string, entry: CachedOrcaYamlHooks): void {
  cachedOrcaYamlHooks.delete(yamlPath)
  cachedOrcaYamlHooks.set(yamlPath, entry)
  if (cachedOrcaYamlHooks.size > MAX_CACHED_ORCA_YAML_ENTRIES) {
    const oldestKey = cachedOrcaYamlHooks.keys().next().value
    if (oldestKey !== undefined) {
      cachedOrcaYamlHooks.delete(oldestKey)
    }
  }
}

export async function loadHooksAsync(repoPath: string): Promise<OrcaHooks | null> {
  const yamlPath = orcaYamlPath(repoPath)
  let fileStats: Stats
  try {
    fileStats = await stat(yamlPath)
  } catch {
    cachedOrcaYamlHooks.delete(yamlPath)
    return null
  }
  if (!fileStats.isFile() || fileStats.size > MAX_ORCA_YAML_BYTES) {
    cachedOrcaYamlHooks.delete(yamlPath)
    return null
  }
  const fingerprint = orcaYamlStatFingerprint(fileStats)
  const cached = cachedOrcaYamlHooks.get(yamlPath)
  if (cached && cached.fingerprint === fingerprint) {
    rememberOrcaYamlHooks(yamlPath, cached)
    return cached.hooks
  }
  const pending = inFlightOrcaYamlLoads.get(yamlPath)
  if (pending) {
    return pending
  }
  const load = (async (): Promise<OrcaHooks | null> => {
    try {
      const { buffer, stats: readStats } = await readNodeFileWithinLimit(
        yamlPath,
        MAX_ORCA_YAML_BYTES,
        { regularFileOnly: true }
      )
      const hooks = parseOrcaYaml(buffer.toString('utf-8'))
      rememberOrcaYamlHooks(yamlPath, {
        fingerprint: orcaYamlStatFingerprint(readStats),
        hooks
      })
      return hooks
    } catch {
      cachedOrcaYamlHooks.delete(yamlPath)
      return null
    }
  })()
  inFlightOrcaYamlLoads.set(yamlPath, load)
  try {
    return await load
  } finally {
    if (inFlightOrcaYamlLoads.get(yamlPath) === load) {
      inFlightOrcaYamlLoads.delete(yamlPath)
    }
  }
}

export async function hasEffectiveArchiveScriptAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string,
  options: { canReadFilesystem?: () => Promise<boolean> } = {}
): Promise<boolean> {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  const archivePolicy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localArchive)
  })
  if (archivePolicy === 'local-only') {
    return Boolean(localArchive)
  }
  if (archivePolicy === 'run-both' && localArchive) {
    return true
  }
  if (options.canReadFilesystem && !(await options.canReadFilesystem())) {
    return false
  }
  const hooksRoot = worktreePath ?? repo.path
  const yamlHooks = await loadHooksAsync(hooksRoot)
  return Boolean(getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.archive)
}
