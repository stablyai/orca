import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { projectRemovalRpcCaller } from '../../callers/rpc-caller-identity'
import { refuseAgentProjectInStoppedDistro } from './agent-project-stopped-distro'
import { ownerOnly } from '../bots/access/caller-gates'
import { isConsentDesktop } from '../host-management/agent-cli-consent-desktop'
import {
  InfisicalHostAuthGet,
  InfisicalHostAuthSet,
  InfisicalConnectorSync,
  InfisicalAuthVerify
} from '#shared/project/secrets/infisical-secret-schema'
import {
  sameInfisicalConnector,
  withInfisicalConnector
} from '#shared/project/secrets/infisical-connector-config'
import { refuseWindowsDriveGitMembers } from '../../../repositories/windows-drive-folder-exemption'
import { projectRepoResultVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'
import {
  captureInfisicalProject,
  getHostProjectSecretBindingStore
} from '../../../../credentials/project-secrets/host-project-secret-binding-store'
import { infisicalConnectorStamp } from '../../../../credentials/project-secrets/infisical-host-auth-store'
import {
  ProjectList,
  ProjectReadInlineIcons,
  ProjectHostSetupClone,
  ProjectHostSetupCreate,
  ProjectHostSetupDelete,
  ProjectHostSetupExistingFolder,
  ProjectHostSetupUpdate,
  ProjectSecretBindingDelete,
  ProjectSecretBindingSet,
  ProjectSecretBindingsList,
  ProjectSecretsReadinessCheck,
  ProjectUpdate
} from '../../../../../shared/rpc-contract/projects/project-runtime-params'
import {
  projectCatalogIcons,
  readCatalogIcons
} from '../../workspace-client-views/deferred-catalog-icons'

function requireInfisicalAuthDesktop(context: RpcContext): void {
  if (!isConsentDesktop(context)) {
    throw new InvalidArgumentError('Infisical authentication settings require Orca desktop.')
  }
}

export const PROJECT_RUNTIME_METHODS = [
  defineMethod({
    name: 'project.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ProjectList,
    handler: (params, { runtime }) => {
      runtime.parts.projects.enrichMissingRepoGitRemoteIdentities()
      const { rows, ...icons } = projectCatalogIcons(
        runtime.listProjects(),
        params.deferInlineIcons
      )
      return { projects: rows, ...icons }
    }
  }),
  defineMethod({
    name: 'project.readInlineIcons',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectReadInlineIcons,
    handler: ({ ids }, { runtime }) =>
      readCatalogIcons(
        [...runtime.parts.catalog.listVisibleRepos(), ...runtime.listProjects()],
        ids
      )
  }),
  defineMethod({
    name: 'project.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectUpdate,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can update project configuration.')
      // Members are validated before any write; a Git member never sources from a Windows drive.
      await refuseWindowsDriveGitMembers(
        params.updates.members,
        (repoId) => context.runtime.parts.host.requireStore().getRepo(repoId)?.path
      )
      return {
        project: context.runtime.updateProject(params.projectId, params.updates)
      }
    }
  }),
  defineMethod({
    name: 'projectHostSetup.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) => {
      runtime.parts.projects.enrichMissingRepoGitRemoteIdentities()
      return { setups: runtime.listVisibleProjectHostSetups() }
    }
  }),
  defineMethod({
    name: 'projectHostSetup.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectHostSetupCreate,
    handler: (params, { runtime }) => ({
      result: runtime.createProjectHostSetup(params)
    })
  }),
  defineMethod({
    name: 'projectHostSetup.setupExistingFolder',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectHostSetupExistingFolder,
    handler: async (params, context) => {
      await refuseAgentProjectInStoppedDistro(context, params)
      return {
        result: projectRepoResultVisibilityForClient(
          await context.runtime.setupProjectExistingFolder(params),
          context
        )
      }
    }
  }),
  defineMethod({
    name: 'projectHostSetup.clone',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectHostSetupClone,
    handler: async (params, context) => {
      await refuseAgentProjectInStoppedDistro(context, {
        path: params.destination,
        cloneUrl: params.url,
        projectId: params.projectId,
        hostId: params.hostId
      })
      return {
        result: projectRepoResultVisibilityForClient(
          await context.runtime.setupProjectClone(params),
          context
        )
      }
    }
  }),
  defineMethod({
    name: 'projectHostSetup.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectHostSetupUpdate,
    handler: async (params, context) => ({
      result: projectRepoResultVisibilityForClient(
        await context.runtime.updateProjectHostSetup(params),
        context
      )
    })
  }),
  defineMethod({
    name: 'projectHostSetup.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectHostSetupDelete,
    handler: (params, context) => ({
      result: projectRepoResultVisibilityForClient(
        context.runtime.deleteProjectHostSetup(params, projectRemovalRpcCaller(context)),
        context
      )
    })
  }),
  defineMethod({
    name: 'project.getInfisicalAuth',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: InfisicalHostAuthGet,
    handler: async ({ projectId }, context) => {
      requireInfisicalAuthDesktop(context)
      const project = context.runtime.listProjects().find((entry) => entry.id === projectId)
      if (!project) {
        throw new InvalidArgumentError('infisical_project_missing_on_host')
      }
      const snapshot = { ...project }
      return {
        ...(await getHostProjectSecretBindingStore().getInfisicalAuthSnapshot(projectId, snapshot)),
        connector: snapshot.config?.secretConnectors?.infisical ?? null,
        connectorStamp: infisicalConnectorStamp(snapshot)
      }
    }
  }),
  defineMethod({
    name: 'project.verifyInfisicalAuth',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: InfisicalAuthVerify,
    handler: (params, context) => {
      requireInfisicalAuthDesktop(context)
      return getHostProjectSecretBindingStore().verifyInfisicalAuth(
        params,
        (id) => context.runtime.listProjects().find((entry) => entry.id === id),
        context.signal
      )
    }
  }),
  defineMethod({
    name: 'project.setInfisicalAuth',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: InfisicalHostAuthSet,
    handler: (params, context) => {
      requireInfisicalAuthDesktop(context)
      if (params.expectedConnectorStamp === undefined) {
        throw new InvalidArgumentError('infisical_connector_conflict')
      }
      return getHostProjectSecretBindingStore().setInfisicalAuth(
        params,
        (projectId) => context.runtime.listProjects().find((entry) => entry.id === projectId),
        (project, connector) =>
          context.runtime.updateProject(project.id, {
            config: withInfisicalConnector(project.config, connector)
          }),
        context.signal
      )
    }
  }),
  defineMethod({
    name: 'project.syncInfisicalConnector',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: InfisicalConnectorSync,
    handler: ({ projectId, change }, context) => {
      requireInfisicalAuthDesktop(context)
      let project = context.runtime.listProjects().find((entry) => entry.id === projectId)
      if (!project) {
        return null
      }
      const current = project.config?.secretConnectors?.infisical
      if (change && !sameInfisicalConnector(current, change.connector)) {
        if (change.expectedConnectorStamp !== infisicalConnectorStamp(project)) {
          throw new InvalidArgumentError('infisical_connector_conflict')
        }
        project = context.runtime.updateProject(projectId, {
          config: withInfisicalConnector(project.config, change.connector)
        })
      }
      return {
        connector: project.config?.secretConnectors?.infisical ?? null,
        connectorStamp: infisicalConnectorStamp(project),
        hasConnectorRevision: project.infisicalConnectorRevision !== undefined
      }
    }
  }),
  defineMethod({
    name: 'project.listSecretBindings',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectSecretBindingsList,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can inspect project secret bindings.')
      return {
        bindings: await getHostProjectSecretBindingStore().listSummaries(params.projectId)
      }
    }
  }),
  defineMethod({
    name: 'project.setSecretBinding',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectSecretBindingSet,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can modify project secret bindings.')
      const project = context.runtime.listProjects().find((entry) => entry.id === params.projectId)
      return {
        binding: await getHostProjectSecretBindingStore().setBinding(
          params,
          project?.config?.secretConnectors ?? {}
        )
      }
    }
  }),
  defineMethod({
    name: 'project.deleteSecretBinding',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectSecretBindingDelete,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can delete project secret bindings.')
      return {
        deleted: await getHostProjectSecretBindingStore().deleteBinding(
          params.projectId,
          params.name
        )
      }
    }
  }),
  defineMethod({
    name: 'project.checkSecretsReadiness',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectSecretsReadinessCheck,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can check project secret readiness.')
      const { project, ...fence } = captureInfisicalProject(() =>
        context.runtime.listProjects().find((entry) => entry.id === params.projectId)
      )
      return getHostProjectSecretBindingStore().checkReadiness({
        projectId: params.projectId,
        ...fence,
        allowInfisicalCliSession: isConsentDesktop(context),
        declarations: params.declarations,
        connectors: project?.config?.secretConnectors,
        fresh: params.fresh
      })
    }
  })
]
