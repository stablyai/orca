import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { ProjectMembersSection } from './ProjectMembersSection'
import { ProjectEnvVarsSection } from './ProjectEnvVarsSection'
import { ProjectSecretConnectorsSection } from './ProjectSecretConnectorsSection'
import { ProjectSecretsSection } from './ProjectSecretsSection'

type ProjectConfigurationSectionsProps = {
  repo: Repo
  project: Project | null
  yamlHooks: OrcaHooks | null
  selectedHostId?: ExecutionHostId
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

export function ProjectConfigurationSections({
  repo,
  project,
  yamlHooks,
  selectedHostId,
  updateProject,
  forceVisible = false
}: ProjectConfigurationSectionsProps): React.JSX.Element | null {
  if (!project || !updateProject) {
    return null
  }
  return (
    <>
      <ProjectMembersSection
        repo={repo}
        project={project}
        updateProject={updateProject}
        forceVisible={forceVisible}
      />
      <ProjectEnvVarsSection
        project={project}
        updateProject={updateProject}
        forceVisible={forceVisible}
      />
      <ProjectSecretConnectorsSection
        project={project}
        updateProject={updateProject}
        forceVisible={forceVisible}
      />
      <ProjectSecretsSection
        project={project}
        yamlHooks={yamlHooks}
        selectedHostId={selectedHostId}
        updateProject={updateProject}
        forceVisible={forceVisible}
      />
    </>
  )
}
