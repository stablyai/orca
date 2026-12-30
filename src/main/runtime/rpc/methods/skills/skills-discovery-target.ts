import type { z } from 'zod'
import type { SkillDiscoveryTargetSchema } from '#shared/skills/discovery/skills'
import { resolveSkillDiscoveryTarget } from '../../../../skills/discovery/skill-discovery-target'
import type { WorkspaceLookupsPart } from '../../../workspaces/catalog/workspace-lookups-part'

// Use the same target resolution for discovery and delete-plan roots, including WSL.
export function resolveDiscoveryTarget(
  params: z.infer<typeof SkillDiscoveryTargetSchema>,
  catalog: Pick<WorkspaceLookupsPart, 'resolveProjectRuntimeForWorktree'>,
  options: { refuseStoppedWslDistro?: boolean } = {}
) {
  const target = params.projectRuntime
    ? params
    : {
        ...params,
        projectRuntime: catalog.resolveProjectRuntimeForWorktree(params.worktreeId)
      }
  return resolveSkillDiscoveryTarget(target, options)
}
