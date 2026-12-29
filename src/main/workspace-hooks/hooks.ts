import { readFileSync, existsSync } from 'node:fs'
import { wslBridgeOfflineDistroOfPath } from '../wsl/host-lifecycle/wsl-bridge-offline'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import { parseOrcaYaml, parseOrcaYamlFile } from '../../shared/workspace-setup/orca-yaml'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { orcaYamlPath } from './orca-yaml-path'
import type { HookRuntimeTarget } from './hook-runtime-target'
import type { OrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { ProjectExecutionRuntimeResolution } from '../../shared/execution-host/project-execution-runtime'
import { runWorkspaceScript, type WorkspaceScriptOptions } from './run-workspace-script'

// A UNC drive-mount repo's file opens only through its drive path.
export function loadHooks(repoPath: string): OrcaHooks | null {
  // An offline bridge project's orca.yaml is reached only over 9P: it has no hooks now.
  if (wslBridgeOfflineDistroOfPath(repoPath)) {
    return null
  }
  const yamlPath = orcaYamlPath(repoPath)
  if (!existsSync(yamlPath)) {
    return null
  }

  try {
    const content = readFileSync(yamlPath, 'utf-8')
    return parseOrcaYaml(content)
  } catch {
    return null
  }
}

/** Single async read returning both presence and parsed hooks; only ENOENT means no file. */
export async function readHooksFileAsync(
  repoPath: string,
  beforeOpen?: () => void,
  invalidVersion?: string
) {
  if (wslBridgeOfflineDistroOfPath(repoPath)) {
    return { exists: false, hooks: null }
  }
  try {
    const options = { regularFileOnly: true, beforeOpen }
    const { buffer, stats } = await readNodeFileWithinLimit(
      orcaYamlPath(repoPath),
      MAX_ORCA_YAML_BYTES,
      options
    )
    const version = [stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(':')
    const hooks =
      invalidVersion === version ? undefined : parseOrcaYamlFile(buffer.toString('utf-8'))
    return hooks === undefined
      ? { exists: true, hooks: null, unreadable: true as const, invalidVersion: version }
      : { exists: true, hooks }
  } catch (error) {
    return isENOENT(error)
      ? { exists: false, hooks: null }
      : { exists: true, hooks: null, unreadable: true as const }
  }
}

/** `loadHooks` off the main thread's sync fs: a missing or unreadable file is no hooks either way. */
export async function loadHooksAsync(repoPath: string): Promise<OrcaHooks | null> {
  return (await readHooksFileAsync(repoPath)).hooks
}

export function hasHooksFile(repoPath: string): boolean {
  return existsSync(orcaYamlPath(repoPath))
}

export async function getEffectiveHooksAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string
): Promise<OrcaHooks | null> {
  return getEffectiveHooksFromConfig(repo, await loadHooksAsync(worktreePath ?? repo.path))
}

function resolveSetupCommandSource(
  repo: WorkspaceHookOwner,
  yamlHooks: OrcaHooks | null
): { source: 'yaml' | 'local' | 'both'; command: string } | null {
  const yamlSetup = yamlHooks?.scripts.setup?.trim()
  const localSetup = repo.hookSettings?.scripts.setup?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localSetup)
  })
  if (policy === 'local-only') {
    return localSetup ? { source: 'local', command: localSetup } : null
  }
  if (policy === 'run-both' && yamlSetup && localSetup) {
    return { source: 'both', command: `${yamlSetup}\n${localSetup}` }
  }
  return yamlSetup ? { source: 'yaml', command: yamlSetup } : null
}

export async function getSetupCommandSourceAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string
): Promise<{ source: 'yaml' | 'local' | 'both'; command: string } | null> {
  return resolveSetupCommandSource(repo, await loadHooksAsync(worktreePath ?? repo.path))
}

export async function runHook(
  hookName: 'setup' | 'archive',
  cwd: string,
  repo: WorkspaceHookOwner,
  hooksPath?: string,
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget,
  options: WorkspaceScriptOptions & { hooks?: OrcaHooks } = {}
  // Failed hooks without an observed exit are unverifiable to the removal gate (#19334).
): Promise<{ success: boolean; output: string; exitCode?: number }> {
  // A caller that already resolved the hooks passes them, so orca.yaml is read once.
  const hooks = options.hooks ?? (await getEffectiveHooksAsync(repo, hooksPath))
  const script = hooks?.scripts[hookName]

  return script
    ? runWorkspaceScript(hookName, script, cwd, repo, projectRuntime, options)
    : { success: true, output: '' }
}
