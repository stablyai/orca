import os from 'node:os'
import { HOST_RESOURCES_METHOD } from '../../../../shared/host-resources'
import { collectHostResources } from '../../../memory/host-resources'
import type { HostResourceVolumePath } from '../../../memory/host-volume-usage'
import { defineMethod, notShared } from '../core'

function hostResourceVolumePaths(runtime: {
  listRepos(): readonly { path: string; worktreeBasePath?: string }[]
  requireStore(): { getSettings(): { workspaceDir?: string } }
}): HostResourceVolumePath[] {
  const paths: HostResourceVolumePath[] = [{ role: 'home', path: os.homedir() }]
  const workspaceDir = runtime.requireStore().getSettings().workspaceDir?.trim()
  if (workspaceDir) {
    paths.push({ role: 'workspace', path: workspaceDir })
  }
  for (const repo of runtime.listRepos()) {
    paths.push({ role: 'workspace', path: repo.path })
    const base = repo.worktreeBasePath?.trim()
    if (base) {
      paths.push({ role: 'workspace', path: base })
    }
  }
  return paths
}

export const HOST_RESOURCES_METHODS = [
  defineMethod({
    name: HOST_RESOURCES_METHOD,
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => collectHostResources(hostResourceVolumePaths(runtime))
  })
]
