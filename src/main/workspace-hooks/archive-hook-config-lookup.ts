import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import type { OrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { orcaYamlPath } from './orca-yaml-path'

const MAX_CACHED_ORCA_YAML_ENTRIES = 128

const cachedOrcaYamlHooks = new Map<string, { fingerprint: string; hooks: OrcaHooks | null }>()
const inFlightOrcaYamlLoads = new Map<string, Promise<OrcaHooks | null>>()

const statFingerprint = (s: Stats): string => `${s.mtimeMs}:${s.ctimeMs}:${s.size}:${s.ino}`

function rememberOrcaYamlHooks(path: string, fingerprint: string, hooks: OrcaHooks | null): void {
  cachedOrcaYamlHooks.delete(path)
  cachedOrcaYamlHooks.set(path, { fingerprint, hooks })
  if (cachedOrcaYamlHooks.size > MAX_CACHED_ORCA_YAML_ENTRIES) {
    const oldest = cachedOrcaYamlHooks.keys().next().value
    if (oldest !== undefined) {
      cachedOrcaYamlHooks.delete(oldest)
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
  const fingerprint = statFingerprint(fileStats)
  const cached = cachedOrcaYamlHooks.get(yamlPath)
  if (cached?.fingerprint === fingerprint) {
    rememberOrcaYamlHooks(yamlPath, cached.fingerprint, cached.hooks)
    return cached.hooks
  }
  // Key pending loads by path + stat fingerprint so edits during an in-flight read never serve stale hooks.
  const loadKey = `${yamlPath}\0${fingerprint}`
  const pending = inFlightOrcaYamlLoads.get(loadKey)
  if (pending) {
    return pending
  }
  const load = readNodeFileWithinLimit(yamlPath, MAX_ORCA_YAML_BYTES, { regularFileOnly: true })
    .then(({ buffer, stats: readStats }) => {
      const hooks = parseOrcaYaml(buffer.toString('utf-8'))
      rememberOrcaYamlHooks(yamlPath, statFingerprint(readStats), hooks)
      return hooks
    })
    .catch(() => {
      cachedOrcaYamlHooks.delete(yamlPath)
      return null
    })
    .finally(() => {
      if (inFlightOrcaYamlLoads.get(loadKey) === load) {
        inFlightOrcaYamlLoads.delete(loadKey)
      }
    })
  inFlightOrcaYamlLoads.set(loadKey, load)
  return load
}

export async function hasEffectiveArchiveScriptAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string,
  options: { canReadFilesystem?: () => Promise<boolean> } = {}
): Promise<boolean> {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localArchive)
  })
  if (policy === 'local-only') {
    return Boolean(localArchive)
  }
  if (policy === 'run-both' && localArchive) {
    return true
  }
  if (options.canReadFilesystem && !(await options.canReadFilesystem())) {
    return false
  }
  const yamlHooks = await loadHooksAsync(worktreePath ?? repo.path)
  return Boolean(getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.archive)
}
