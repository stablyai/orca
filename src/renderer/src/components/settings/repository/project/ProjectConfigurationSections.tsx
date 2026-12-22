import { useState } from 'react'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { ProjectMembersSection } from './ProjectMembersSection'
import { ProjectEnvVarsSection } from './ProjectEnvVarsSection'
import {
  ProjectSecretConnectorsSection,
  type SecretProviderDialogKind
} from './ProjectSecretConnectorsSection'
import { ProjectSecretsSection } from './ProjectSecretsSection'

type ProjectConfigurationSectionsProps = {
  repo: Repo
  project: Project | null
  yamlHooks: OrcaHooks | null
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
  updateProject,
  forceVisible = false
}: ProjectConfigurationSectionsProps): React.JSX.Element | null {
  const [openProvider, setOpenProvider] = useState<SecretProviderDialogKind>(null)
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
        openProvider={openProvider}
        onOpenProviderChange={setOpenProvider}
        project={project}
        updateProject={updateProject}
        forceVisible={forceVisible || openProvider !== null}
      />
      <ProjectSecretsSection
        onRequestProviderSetup={setOpenProvider}
        project={project}
        yamlHooks={yamlHooks}
        updateProject={updateProject}
        forceVisible={forceVisible}
      />
    </>
  )
}
