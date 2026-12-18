import { deleteProjectChatDrafts } from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import type { AppState } from '../types'
import type {
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateResult
} from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { omitSparsePresetsForRepos } from '../slices/worktrees/create/sparse-presets'
import { repoMatchesHostIdentity } from '../repos/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RepoSlice } from '../repos/repo-state'
import { ERROR_TOAST_DURATION } from '../repos/repo-state'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { normalizeProjectRow } from '../../../../shared/project/catalog/project-catalog-row-normalization'
import {
  assertNotSshProjectHost,
  assertProjectHostSetupMutationRuntimeCapabilities,
  getProjectSetupRuntimeTarget,
  isSameProjectHostSetup,
  prepareProjectHostSetupMutation,
  upsertProjectHostSetup
} from './project-host-routing'
import { prepareFolderProjectPin } from './folder-project-link'
import { toastProjectAddFailure } from './project-add-failure-toast'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { applyInheritedProjectGroups } from '../../../../shared/project/groups/project-group-inheritance'
import { isRepoKeyedProjectId } from '../../../../shared/project/host-setup/project-host-setup-projection'
import { upsertProjectKeepingLocalName } from '../../../../shared/project/catalog/project-compatibility-merge'

function upsertSetupRepo(repos: readonly Repo[], repo: Repo): Repo[] {
  const hostId = getRepoExecutionHostId(repo)
  const matches = (entry: Repo): boolean => repoMatchesHostIdentity(entry, repo.id, hostId)
  return repos.some(matches)
    ? repos.map((entry) => (matches(entry) ? repo : entry))
    : [...repos, repo]
}

export function createProjectHostSetupActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<
  RepoSlice,
  | 'setupProjectExistingFolder'
  | 'createProjectHostSetup'
  | 'updateProjectHostSetup'
  | 'deleteProjectHostSetup'
  | 'setupProjectClone'
> {
  return {
    setupProjectExistingFolder: async (args) => {
      try {
        assertNotSshProjectHost(get(), args.hostId)
        const target = getProjectSetupRuntimeTarget(args.hostId)
        const folderLink = args.kind === 'folder' && isRepoKeyedProjectId(args.projectId)
        await assertProjectHostSetupMutationRuntimeCapabilities(target, folderLink)
        const pinSource = folderLink ? await prepareFolderProjectPin(get(), args) : undefined
        const projectProviderIdentity =
          args.projectProviderIdentity ??
          get().projects.find((project) => project.id === args.projectId)?.providerIdentity
        // Why: the target host may not have a project record yet; carry the selected source-host identity across the boundary.
        const setupArgs = projectProviderIdentity ? { ...args, projectProviderIdentity } : args
        const result =
          target.kind === 'local'
            ? await window.api.projects.setupExistingFolder(setupArgs)
            : (
                await callRuntimeRpc<{ result: ProjectHostSetupResult }>(
                  target,
                  'projectHostSetup.setupExistingFolder',
                  setupArgs,
                  { timeoutMs: 15_000 }
                )
              ).result
        await pinSource?.(result)
        const adoptedRepo = adoptFromEndpoint(target, {
          kind: 'repo',
          row: result.repo
        })
        const repo = folderLink
          ? applyInheritedProjectGroups(get().repos, [adoptedRepo])[0]
          : adoptedRepo
        const setup = adoptFromEndpoint(target, {
          kind: 'projectHostSetup',
          row: result.setup
        })
        const project = normalizeProjectRow(result.project)
        set((s) => {
          const nextRepos = upsertSetupRepo(s.repos, repo)
          const nextSetups = upsertProjectHostSetup(s.projectHostSetups, setup)
          const oldId = folderLink
            ? s.projectHostSetups.find((entry) => isSameProjectHostSetup(entry, setup))?.projectId
            : undefined
          const projects =
            oldId && oldId !== project.id && !nextSetups.some((entry) => entry.projectId === oldId)
              ? s.projects.filter((entry) => entry.id !== oldId || entry.isStandalone)
              : s.projects
          const nextProjects = upsertProjectKeepingLocalName(projects, project, nextRepos)
          return {
            repos: nextRepos,
            projects: nextProjects,
            projectHostSetups: nextSetups
          }
        })
        toast.success(translate('auto.store.slices.repos.8bb3ad7935', 'Project added'), {
          description: repo.displayName
        })
        return { ...result, project, repo, setup }
      } catch (err) {
        console.error('Failed to set up project on host:', err)
        toastProjectAddFailure(err)
        return null
      }
    },

    createProjectHostSetup: async (args) => {
      try {
        const target = getProjectSetupRuntimeTarget(args.hostId)
        await assertProjectHostSetupMutationRuntimeCapabilities(target)
        const result =
          target.kind === 'local'
            ? await window.api.projects.createHostSetup(args)
            : (
                await callRuntimeRpc<{ result: ProjectHostSetupCreateResult }>(
                  target,
                  'projectHostSetup.create',
                  args,
                  { timeoutMs: 15_000 }
                )
              ).result
        const setup = adoptFromEndpoint(target, {
          kind: 'projectHostSetup',
          row: result.setup
        })
        const project = normalizeProjectRow(result.project)
        set((s) => ({
          projects: upsertProjectKeepingLocalName(s.projects, project, s.repos),
          projectHostSetups: upsertProjectHostSetup(s.projectHostSetups, setup)
        }))
        return { project, setup }
      } catch (err) {
        console.error('Failed to create project host setup:', err)
        toastProjectAddFailure(err)
        return null
      }
    },

    updateProjectHostSetup: async (args) => {
      try {
        const { target, hostArgs } = await prepareProjectHostSetupMutation(
          get().projectHostSetups,
          args,
          !!args.updates.pinFolderProjectId
        )
        const result =
          target.kind === 'local'
            ? await window.api.projects.updateHostSetup(hostArgs)
            : (
                await callRuntimeRpc<{ result: ProjectHostSetupUpdateResult }>(
                  target,
                  'projectHostSetup.update',
                  hostArgs,
                  { timeoutMs: 15_000 }
                )
              ).result
        const setup = adoptFromEndpoint(target, {
          kind: 'projectHostSetup',
          row: result.setup
        })
        const project = normalizeProjectRow(result.project)
        const repo = result.repo
          ? adoptFromEndpoint(target, { kind: 'repo', row: result.repo })
          : undefined
        set((s) => {
          const nextRepos = repo ? upsertSetupRepo(s.repos, repo) : s.repos
          return {
            repos: nextRepos,
            projects: upsertProjectKeepingLocalName(s.projects, project, nextRepos),
            projectHostSetups: upsertProjectHostSetup(s.projectHostSetups, setup),
            ...('path' in args.updates ? { folderWorkspacePathStatuses: {} } : {})
          }
        })
        return { ...result, project, repo, setup }
      } catch (err) {
        if (args.updates.pinFolderProjectId) {
          throw err
        }
        console.error('Failed to update project host setup:', err)
        toastProjectAddFailure(err)
        return null
      }
    },

    deleteProjectHostSetup: async (args) => {
      try {
        const { target, hostArgs } = await prepareProjectHostSetupMutation(
          get().projectHostSetups,
          args
        )
        const result =
          target.kind === 'local'
            ? await window.api.projects.deleteHostSetup(hostArgs)
            : (
                await callRuntimeRpc<{ result: ProjectHostSetupDeleteResult }>(
                  target,
                  'projectHostSetup.delete',
                  hostArgs,
                  { timeoutMs: 15_000 }
                )
              ).result
        const repo = result.repo
          ? adoptFromEndpoint(target, { kind: 'repo', row: result.repo })
          : undefined
        const repoHostId = repo ? getRepoExecutionHostId(repo) : null
        if (repo && repoHostId) {
          deleteProjectChatDrafts(repo.id, repoHostId)
        }
        const removedSetup = adoptFromEndpoint(target, {
          kind: 'projectHostSetup',
          row: result.setup
        })
        set((s) => {
          const projectHostSetups = s.projectHostSetups.filter(
            (setup) => !isSameProjectHostSetup(setup, removedSetup)
          )
          const repos =
            repo && repoHostId
              ? s.repos.filter((entry) => !repoMatchesHostIdentity(entry, repo.id, repoHostId))
              : s.repos
          const projects =
            repo && !projectHostSetups.some((setup) => setup.projectId === result.project.id)
              ? s.projects.filter((project) => project.id !== result.project.id)
              : s.projects
          const survivingRepoIds = new Set(repos.map((r) => r.id))
          const removedRepoIds = s.repos.filter((r) => !survivingRepoIds.has(r.id)).map((r) => r.id)
          return {
            repos,
            projects,
            projectHostSetups,
            ...omitSparsePresetsForRepos(s, removedRepoIds)
          }
        })
        return { ...result, repo }
      } catch (err) {
        console.error('Failed to delete project host setup:', err)
        const message = readIpcErrorDetail(err) ?? String(err)
        toast.error(
          translate('auto.store.slices.repos.removeProjectFailed', 'Failed to remove project'),
          {
            description: message,
            duration: ERROR_TOAST_DURATION
          }
        )
        return null
      }
    },

    setupProjectClone: async (args) => {
      try {
        assertNotSshProjectHost(get(), args.hostId)
        const target = getProjectSetupRuntimeTarget(args.hostId)
        await assertProjectHostSetupMutationRuntimeCapabilities(target)
        const repo =
          target.kind === 'local'
            ? await window.api.repos.clone({
                url: args.url,
                destination: args.destination,
                folderName: args.folderName
              })
            : (
                await callRuntimeRpc<{ repo: Repo }>(
                  target,
                  'repo.clone',
                  {
                    url: args.url,
                    destination: args.destination,
                    folderName: args.folderName
                  },
                  // Cloning is the user's act: it may wake an idle-stopped WSL host (#46567).
                  { timeoutMs: 10 * 60_000, wake: true }
                )
              ).repo
        return await get().setupProjectExistingFolder({
          projectId: args.projectId,
          hostId: args.hostId,
          path: repo.path,
          kind: 'git',
          displayName: args.displayName,
          setupMethod: 'cloned'
        })
      } catch (err) {
        console.error('Failed to clone project on host:', err)
        toastProjectAddFailure(err)
        return null
      }
    }
  }
}
