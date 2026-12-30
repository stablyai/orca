import type {
  Project,
  ProjectHostSetup,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateResult
} from '../../shared/project/project-types'
import type { FolderWorkspaceCreateResult } from '#shared/folder-workspaces/folder-workspace-create'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'

type ProjectListRow = Pick<Project, 'id' | 'displayName' | 'providerIdentity'>

export function formatProjectList(result: { projects: ProjectListRow[] }): string {
  if (result.projects.length === 0) {
    return 'No projects found.'
  }
  return result.projects
    .map((project) => {
      const identity = project.providerIdentity
        ? `${project.providerIdentity.provider}:${project.providerIdentity.owner}/${project.providerIdentity.repo}`
        : 'no-provider'
      return `${project.id}  ${project.displayName}  ${identity}`
    })
    .join('\n')
}

export function formatProjectGroupList(result: { groups: ProjectGroup[] }): string {
  if (result.groups.length === 0) {
    return 'No project groups found.'
  }
  return result.groups
    .map((group) => `${group.id}  ${group.name}  ${group.parentPath ?? 'no folder'}`)
    .join('\n')
}

export function formatFolderWorkspaceCreateResult(result: FolderWorkspaceCreateResult): string {
  const { folderWorkspace, warning } = result
  const created = `Created folder workspace ${folderWorkspace.name} (folder:${folderWorkspace.id}) at ${folderWorkspace.folderPath}`
  return warning ? `${created}\nWarning: ${withoutSetupFlagHint(warning)}` : created
}

// `folder-workspace create` has no --setup flag, so drop the runtime's worktree-create hint.
export function withoutSetupFlagHint(warning: string): string {
  return warning
    .replace(/; pass --setup run(?: to run it)?(?=\.|$)/g, '')
    .replace(/ or pass --setup run(?: to run it)?(?=\.|$)/g, '')
}

export function formatProjectHostSetupList(result: { setups: ProjectHostSetup[] }): string {
  if (result.setups.length === 0) {
    return 'No project host setups found.'
  }
  return result.setups
    .map(
      (setup) =>
        `${setup.id}  project:${setup.projectId}  host:${setup.hostId}  ${setup.setupState}  ${setup.path}`
    )
    .join('\n')
}

export function formatProjectHostSetupResult(result: { result: ProjectHostSetupResult }): string {
  const { project, setup, repo } = result.result
  return formatProjectHostSetupResultFields(project, setup, repo.id)
}

export function formatProjectHostSetupCreateResult(result: {
  result: ProjectHostSetupCreateResult
}): string {
  const { project, setup } = result.result
  return formatProjectHostSetupResultFields(project, setup, undefined)
}

export function formatProjectHostSetupUpdateResult(result: {
  result: ProjectHostSetupUpdateResult
}): string {
  const { project, setup, repo } = result.result
  return formatProjectHostSetupResultFields(project, setup, repo?.id)
}

export function formatProjectHostSetupDeleteResult(result: {
  result: ProjectHostSetupDeleteResult
}): string {
  const { project, setup, repo } = result.result
  return [
    `deleted: ${setup.id}`,
    formatProjectHostSetupResultFields(project, setup, repo?.id)
  ].join('\n')
}

function formatProjectHostSetupResultFields(
  project: Project,
  setup: ProjectHostSetup,
  repoId: string | undefined
): string {
  return [
    `projectId: ${project.id}`,
    `project: ${project.displayName}`,
    `setupId: ${setup.id}`,
    `hostId: ${setup.hostId}`,
    `path: ${setup.path}`,
    `state: ${setup.setupState}`,
    `method: ${setup.setupMethod}`,
    `repoId: ${repoId ?? 'none'}`
  ].join('\n')
}
