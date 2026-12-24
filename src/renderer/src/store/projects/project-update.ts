import { toast } from 'sonner'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Project, ProjectUpdateArgs } from '../../../../shared/project/project-types'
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
import { normalizeProjectRow } from '../../../../shared/project/catalog/project-catalog-row-normalization'
import {
  adoptEndpointProject,
  preserveLocalDiskMembersAfterEndpointUpdate,
  translateProjectMembersForEndpoint
} from '../../../../shared/project/catalog/endpoint-catalog-adoption'
import { translate } from '@/i18n/i18n'

async function writeProject(
  target: ReturnType<typeof getProjectSetupRuntimeTarget>,
  projectId: string,
  updates: ProjectUpdateArgs['updates'],
  background = false
) {
  if (target.kind === 'local') {
    return window.api.projects.update({ projectId, updates })
  }
  const result = await callRuntimeRpc<{ project: Project; appliedNewTabAgent?: boolean }>(
    target,
    'project.update',
    { projectId, updates },
    { timeoutMs: background ? 10_000 : 15_000, background }
  )
  const requested =
    updates.newTabAgent !== undefined
      ? updates.newTabAgent
      : updates.config?.agentDefaults?.newTabAgent
  if (
    (updates.newTabAgent !== undefined && !result.appliedNewTabAgent) ||
    (requested !== undefined &&
      (result.project?.config?.agentDefaults?.newTabAgent ?? null) !== requested)
  ) {
    throw new Error('The project host did not save the requested new-tab agent.')
  }
  return result.project
}

export function createProjectUpdateActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'updateProject'> {
  return {
    updateProject: async (projectId, updates, hostId) => {
      try {
        // Why: the caller names the host whose project row it edits; focus never picks it.
        const target = getProjectSetupRuntimeTarget(hostId)
        const outboundUpdates =
          target.kind !== 'local' && updates.members
            ? { ...updates, members: translateProjectMembersForEndpoint(target, updates.members) }
            : updates
        const updatedProject = await writeProject(target, projectId, outboundUpdates)
        if (!updatedProject) {
          return false
        }
        // Why: the merge spreads updatedProject.sourceRepoIds, which throws if the host sent a non-array.
        const normalizedProject = adoptEndpointProject(target, normalizeProjectRow(updatedProject))
        const runtimePreferenceChanged = 'localWindowsRuntimePreference' in updates
        set((state) => ({
          projects: state.projects.map((project) =>
            project.id === projectId
              ? mergeUpdatedProjectCompatibilityProject(
                  project,
                  target.kind === 'local'
                    ? normalizedProject
                    : preserveLocalDiskMembersAfterEndpointUpdate(
                        project.members,
                        normalizedProject
                      ),
                  updates,
                  getReposById(state.repos)
                )
              : project
          ),
          folderWorkspacePathStatuses: {}
        }))
        if (runtimePreferenceChanged) {
          get().clearLocalDetectedAgents()
          notifyInstalledAgentSkillsChanged()
        }
        // Mirror portable project config (e.g. secretConnectors, secretDeclarations) to other paired non-SSH hosts.
        if (updates.config || updates.newTabAgent !== undefined) {
          const primaryHostId = hostId ?? LOCAL_EXECUTION_HOST_ID
          const siblingHostIds = new Set(
            get()
              .projectHostSetups.filter((setup) => {
                if (setup.projectId !== projectId || setup.hostId === primaryHostId) {
                  return false
                }
                const kind = parseExecutionHostId(setup.hostId)?.kind
                return kind === 'runtime' || kind === 'local'
              })
              .map((setup) => setup.hostId)
          )
          if (siblingHostIds.size > 0) {
            const siblingList = [...siblingHostIds]
            const mirrorResults = await Promise.allSettled(
              siblingList.map((siblingHostId) => {
                const siblingTarget = getProjectSetupRuntimeTarget(siblingHostId)
                return writeProject(
                  siblingTarget,
                  projectId,
                  {
                    ...(updates.config ? { config: updates.config } : {}),
                    ...(updates.newTabAgent !== undefined
                      ? { newTabAgent: updates.newTabAgent }
                      : {})
                  },
                  true
                ).then((saved) => {
                  if (!saved) {
                    throw new Error('Project not found on sibling host.')
                  }
                })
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
