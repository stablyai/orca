import { toast } from 'sonner'
import type { AppStoreGet, AppStoreSet } from '../types'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import type { RepoSlice } from '../repos/repo-state'
import { getProjectSetupRuntimeTarget } from './project-host-routing'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getReposById,
  mergeUpdatedProjectCompatibilityProject
} from '../../../../shared/project/catalog/project-compatibility-merge'
import { dropRemoteRuntimePreference } from '#shared/project/catalog/project-host-reply-merge'
import { normalizeProjectRow } from '../../../../shared/project/catalog/project-catalog-row-normalization'
import {
  adoptEndpointProject,
  preserveLocalDiskMembersAfterEndpointUpdate,
  translateProjectMembersForEndpoint
} from '../../../../shared/project/catalog/endpoint-catalog-adoption'
import { translate } from '@/i18n/i18n'
import { projectConfigSiblingHostIds } from './project-config-siblings'

export function createProjectUpdateActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'updateProject'> {
  return {
    updateProject: async (projectId, updates, hostId) => {
      try {
        // Why: the caller names the host whose project row it edits; focus never picks it.
        const target = getProjectSetupRuntimeTarget(hostId)
        const portableUpdates = updates.config
          ? { ...updates, preserveInfisicalConnector: true as const }
          : updates
        const outboundUpdates =
          target.kind !== 'local' && updates.members
            ? {
                ...portableUpdates,
                members: translateProjectMembersForEndpoint(target, updates.members)
              }
            : portableUpdates
        const updatedProject =
          target.kind === 'local'
            ? await window.api.projects.update({ projectId, updates: outboundUpdates })
            : (
                await callRuntimeRpc(
                  target,
                  'project.update',
                  { projectId, updates: outboundUpdates },
                  { timeoutMs: 15_000 }
                )
              ).project
        if (!updatedProject) {
          return false
        }
        // Why: the merge spreads updatedProject.sourceRepoIds, which throws if the host sent a non-array.
        const normalizedProject = adoptEndpointProject(target, normalizeProjectRow(updatedProject))
        const runtimePreferenceChanged = 'localWindowsRuntimePreference' in updates
        set((state) => {
          const reposById = getReposById(state.repos)
          return {
            projects: state.projects.map((project) =>
              project.id === projectId
                ? mergeUpdatedProjectCompatibilityProject(
                    project,
                    target.kind === 'local'
                      ? normalizedProject
                      : preserveLocalDiskMembersAfterEndpointUpdate(
                          project.members,
                          dropRemoteRuntimePreference(project, normalizedProject, reposById)
                        ),
                    updates,
                    reposById
                  )
                : project
            ),
            folderWorkspacePathStatuses: {}
          }
        })
        if (runtimePreferenceChanged) {
          get().clearLocalDetectedAgents()
          notifyInstalledAgentSkillsChanged()
        }
        // Mirror portable project config (e.g. secretConnectors, secretDeclarations) to other paired non-SSH hosts.
        if (updates.config) {
          const primaryHostId = hostId ?? LOCAL_EXECUTION_HOST_ID
          const siblingHostIds = projectConfigSiblingHostIds(
            get().projectHostSetups,
            projectId,
            primaryHostId
          )
          if (siblingHostIds.size > 0) {
            const siblingList = [...siblingHostIds]
            const mirrorResults = await Promise.allSettled(
              siblingList.map((siblingHostId) => {
                const siblingTarget = getProjectSetupRuntimeTarget(siblingHostId)
                const mirrorUpdates = {
                  config: updates.config,
                  preserveInfisicalConnector: true as const
                }
                return siblingTarget.kind === 'local'
                  ? window.api.projects.update({ projectId, updates: mirrorUpdates })
                  : callRuntimeRpc(
                      siblingTarget,
                      'project.update',
                      { projectId, updates: mirrorUpdates },
                      { timeoutMs: 10_000, background: true }
                    )
              })
            )
            const failedLabels: string[] = []
            const runtimeEnvs = get().runtimeEnvironments
            for (let i = 0; i < mirrorResults.length; i += 1) {
              if (mirrorResults[i]?.status === 'rejected') {
                const failedId = siblingList[i]!
                const parsed = parseExecutionHostId(failedId)
                const label =
                  parsed?.kind === 'runtime'
                    ? (runtimeEnvs.find((e) => e.id === parsed.environmentId)?.name ??
                      parsed.environmentId)
                    : translate('settings.browser.clientHostedRemote.optionDevice', 'This device')
                failedLabels.push(label)
              }
            }
            if (failedLabels.length > 0) {
              const separator = translate(
                'components.settings.workspaceCleanup.listSeparator',
                ', '
              )
              toast.warning(
                translate(
                  'auto.store.projects.syncPartialWarning',
                  'Updated project settings, but could not sync to: {{hosts}}',
                  { hosts: failedLabels.join(separator) }
                )
              )
            }
          }
        }
        return true
      } catch (err) {
        console.error('Failed to update project:', err)
        return false
      }
    }
  }
}
