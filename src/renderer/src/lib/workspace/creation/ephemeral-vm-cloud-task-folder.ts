// A Cloud workspace from a multi-repo project (projects on Orca Cloud D8/P3). The sandbox cloned every
// repository into its own folder under its project folder (main named the folders, from the same
// orcaCloudProjectCheckouts). Here the VM's Orca learns that folder as a multi-repo project, as a nested
// import on a desktop does: the folder is the anchor and each clone a git member. Orca on the VM then makes
// the workspace one task folder (a worktree per repository, each one's orca.yaml setup, one pull request
// per changed repository), with upstream's code and nothing Cloud-specific past this point.
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  orcaCloudProjectCheckouts,
  orcaCloudSandboxProjectId,
  type OrcaCloudProjectCheckout
} from '../../../../../shared/project/cloud/project-cloud-checkouts'
import type {
  ProjectHostSetupExistingFolderArgs,
  ProjectMember
} from '../../../../../shared/project/project-types'

export type CloudTaskFolderPlan = {
  /** The project's id on the sandbox (not this computer's: its members are the VM's clones). */
  sandboxProjectId: string
  checkouts: OrcaCloudProjectCheckout[]
}

/** The plan for an Orca Cloud create from a multi-repo project; null for every other create. */
export function cloudTaskFolderPlan(recipe: {
  provider?: 'orca-cloud'
  projectId: string
}): CloudTaskFolderPlan | null {
  if (recipe.provider !== 'orca-cloud') {
    return null
  }
  const { projects, repos } = useAppStore.getState()
  const project = projects.find((entry) => entry.id === recipe.projectId)
  const checkouts = project ? orcaCloudProjectCheckouts(project, repos) : null
  return checkouts
    ? { sandboxProjectId: orcaCloudSandboxProjectId(recipe.projectId), checkouts }
    : null
}

/** The setup of the sandbox's project folder: a plain folder, under the sandbox's project id. */
export function cloudTaskFolderSetupArgs(
  plan: CloudTaskFolderPlan,
  args: ProjectHostSetupExistingFolderArgs
): ProjectHostSetupExistingFolderArgs {
  return { ...args, projectId: plan.sandboxProjectId, kind: 'folder' }
}

/**
 * Each clone as a git member of the sandbox's project. The paths are the VM's own, so the members are
 * bound to its local host, as a nested import binds them; the folder itself is the anchor.
 */
export function cloudTaskFolderMembers(
  rootPath: string,
  plan: CloudTaskFolderPlan
): ProjectMember[] {
  const root = rootPath.replace(/\/+$/, '')
  return plan.checkouts.map((checkout) => ({
    id: `member_${checkout.dir}`,
    displayName: checkout.dir,
    kind: 'git',
    sourcePath: `${root}/${checkout.dir}`,
    sourceHostId: LOCAL_EXECUTION_HOST_ID,
    relativePath: checkout.dir,
    ...(checkout.ref ? { defaultBaseBranch: checkout.ref } : {})
  }))
}

export async function registerCloudTaskFolderMembers(
  args: Pick<ProjectHostSetupExistingFolderArgs, 'hostId' | 'path'>,
  plan: CloudTaskFolderPlan
): Promise<void> {
  await callRuntimeRpc(
    getProjectSetupRuntimeTarget(args.hostId),
    'project.update',
    {
      projectId: plan.sandboxProjectId,
      updates: { members: cloudTaskFolderMembers(args.path, plan) }
    },
    { timeoutMs: 15_000 }
  )
}
