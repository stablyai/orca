import { toast } from 'sonner'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Project } from '../../../../shared/project/project-types'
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
import { normalizeProjectTags } from '../../../../shared/project/project-tags'
import {
  adoptEndpointProject,
  preserveLocalDiskMembersAfterEndpointUpdate,
  translateProjectMembersForEndpoint
} from '../../../../shared/project/catalog/endpoint-catalog-adoption'
import { translate } from '@/i18n/i18n'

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
        const updatedProject =
          target.kind === 'local'
            ? await window.api.projects.update({ projectId, updates })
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
        if ('tags' in updates && !projectReturnedRequestedTags(updatedProject, updates.tags)) {
          // Why: an older paired server strips the unknown `tags` field and echoes the unchanged project.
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
        // Mirror portable project config (e.g. secretConnectors, secretDeclarations) and tags to other paired non-SSH hosts.
        const portableUpdates = {
          ...(updates.config ? { config: updates.config } : {}),
          ...('tags' in updates ? { tags: updates.tags } : {})
        }
        if (Object.keys(portableUpdates).length > 0) {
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
              siblingList.map(async (siblingHostId) => {
                const siblingTarget = getProjectSetupRuntimeTarget(siblingHostId)
                const mirrored =
                  siblingTarget.kind === 'local'
                    ? await window.api.projects.update({ projectId, updates: portableUpdates })
                    : (
                        await callRuntimeRpc(
                          siblingTarget,
                          'project.update',
                          { projectId, updates: portableUpdates },
                          { timeoutMs: 10_000, background: true }
                        )
                      ).project
                if (
                  'tags' in updates &&
                  (!mirrored || !projectReturnedRequestedTags(mirrored, updates.tags))
                ) {
                  throw new Error('host did not save the project tags')
                }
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

/** False when the host ignored a requested tag write, e.g. an older server that does not know `tags`. */
export function projectReturnedRequestedTags(
  updated: Pick<Project, 'tags'>,
  requested: readonly string[] | undefined
): boolean {
  if (!Array.isArray(updated.tags)) {
    return false
  }
  const wanted = normalizeProjectTags(requested)
  const saved = normalizeProjectTags(updated.tags)
  return wanted.length === saved.length && wanted.every((tag, index) => tag === saved[index])
}
