import { defineMethod } from '../../core'
import { projectRemovalRpcCaller } from '../../callers/rpc-caller-identity'
import { refuseAgentProjectInStoppedDistro } from './agent-project-stopped-distro'
import { ownerOnly } from '../bots/access/caller-gates'
import { refuseWindowsDriveGitMembers } from '../../../repositories/windows-drive-folder-exemption'
import { projectRepoResultVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'
import { getHostProjectSecretBindingStore } from '../../../../credentials/project-secrets/host-project-secret-binding-store'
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
  ProjectSuggestMembers,
  ProjectUpdate
} from '#shared/rpc-contract/projects/project-runtime-params'
import { readAntigravityChatApiKey } from '../../../../antigravity/chat/antigravity-chat-api-key-store'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getMainHttpClient } from '../../../../network/http-client'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { suggestProjectMembers } from '../../../../project/project-member-suggestion'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../../agent-session/installation/structured-agent-session-host-refusal'
import {
  projectCatalogIcons,
  readCatalogIcons
} from '../../workspace-client-views/deferred-catalog-icons'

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
    name: 'project.suggestMembers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ProjectSuggestMembers,
    handler: (params, { runtime, signal }) =>
      suggestProjectMembers(
        {
          listProjects: () => runtime.listProjects(),
          getSettings: () => runtime.parts.host.store?.getSettings?.(),
          getAgentEnvResolvers: () =>
            runtime.parts.host.accounts.getCommitMessageAgentEnvironment?.(),
          getStateDirectory: () => getProfileUserDataPath(),
          ensureChatHost: () =>
            ensureStructuredAgentSessionHostUnlessRefused(() =>
              runtime.parts.chatHost.ensureStructuredAgentSessionHost({
                refuseDuringShutdown: true
              })
            ).then(() => undefined),
          generateNativeText: (input) => {
            const adapter = getStructuredAgentSessionHost()?.deps.adapter
            return adapter?.generateText ? adapter.generateText(input) : Promise.resolve(null)
          },
          readGeminiApiKey: () => readAntigravityChatApiKey(),
          fetchDecision: (url, init) => getMainHttpClient().fetch(url, init)
        },
        params,
        signal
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
      const project = context.runtime.listProjects().find((entry) => entry.id === params.projectId)
      return getHostProjectSecretBindingStore().checkReadiness({
        projectId: params.projectId,
        declarations: params.declarations,
        connectors: project?.config?.secretConnectors,
        fresh: params.fresh
      })
    }
  })
]
