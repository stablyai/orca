import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { parseOrcaYaml } from '../../shared/workspace-setup/orca-yaml'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { orcaYamlPath } from './hooks'

export async function loadEffectiveWorkspaceHooks(repo: WorkspaceHookOwner, worktreePath?: string) {
  const config = await readNodeFileWithinLimit(
    orcaYamlPath(worktreePath ?? repo.path),
    MAX_ORCA_YAML_BYTES,
    { regularFileOnly: true }
  ).catch(() => null)
  return getEffectiveHooksFromConfig(repo, config && parseOrcaYaml(config.buffer.toString('utf8')))
}
