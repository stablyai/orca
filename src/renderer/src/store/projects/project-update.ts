import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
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
import {
  adoptEndpointProject,
  preserveLocalDiskMembersAfterEndpointUpdate,
  translateProjectMembersForEndpoint
} from '../../../../shared/project/catalog/endpoint-catalog-adoption'

export function createProjectUpdateActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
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
                await callRuntimeRpc<{ project: Project }>(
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
        if (updates.config) {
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
            await Promise.allSettled(
              [...siblingHostIds].map((siblingHostId) => {
                const siblingTarget = getProjectSetupRuntimeTarget(siblingHostId)
                return siblingTarget.kind === 'local'
                  ? window.api.projects.update({ projectId, updates: { config: updates.config } })
                  : callRuntimeRpc<{ project: Project }>(
                      siblingTarget,
                      'project.update',
                      { projectId, updates: { config: updates.config } },
                      { timeoutMs: 10_000 }
                    )
              })
            )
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
