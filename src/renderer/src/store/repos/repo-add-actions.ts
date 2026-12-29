import { toast } from 'sonner'
import type { AppStoreGet, AppStoreSet } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoKind, isGitRepoKind } from '../../../../shared/repository/repo-kind'
import { getRepoHostIdentity } from '../../../../shared/repository/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '../../runtime/rpc/targets/runtime-client-target'
import { defaultCreationHost } from '@/runtime/hosts/selection/default-creation-host'
import { markOnboardingProjectAdded } from '@/store/onboarding/onboarding-project-checklist'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RepoSlice } from './repo-state'
import { ERROR_TOAST_DURATION } from './repo-state'
import { fetchRuntimeAddProjectPathStatus, getRuntimeEnvironmentDisplayName } from './owner-routing'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { mergeProjectCompatibilityForHostRepoChange } from './repo-catalog-identity'
import {
  applyRepoOrderPreservingCurrentRef,
  captureBaseRepoOrderIdentities,
  restoreBaseRepoOrder
} from './repo-base-order'
import { warnIfProjectKnownInAnotherProfile } from '../projects/project-profile-presence'
import { warnIfProjectCrossesWslFilesystemBoundary } from '../projects/project-wsl-filesystem-boundary-advisory'
import { selectWorktreesByRepo } from '../workspaces/catalog/workspace-record-fields'
import {
  clearPendingRuntimeRepoRemoval,
  runExclusiveForRuntimeEnvironment
} from './pending-runtime-repo-removals'
import { RuntimeRpcCallError } from '../../runtime/rpc/calls/runtime-rpc-result'
import { readWslHostWindowsDriveRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { errorMessage } from '../../../../shared/errors/error-message'
import { showWslHostWindowsDriveRefusal } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import { selectWslHostEnvironmentUnavailableReason } from '@/runtime/hosts/wsl/wsl-host-connect-gate'
import { oneClickAddHost, pickDefaultWslHostFolder } from './pick-default-wsl-host-folder'
import { showAddProjectFailure } from './wsl-host-ready-for-add'

export function createRepoAddActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<RepoSlice, 'addRepoPath' | 'addRepo' | 'addNonGitFolder'> {
  return {
    addRepoPath: async (path, kind = 'git', options) => {
      try {
        // Why: a new project has no row yet; without a picked host it goes to the default host.
        const target =
          options && 'runtimeEnvironmentId' in options
            ? runtimeTargetForOwnerEnvironment(options.runtimeEnvironmentId ?? null)
            : defaultCreationHost(get().settings)
        const displayName = options?.displayName?.trim() || undefined
        let repo: Repo
        try {
          if (target.kind === 'local') {
            const result = await window.api.repos.add({
              path,
              kind,
              ...(displayName ? { displayName } : {})
            })
            if ('error' in result) {
              throw new Error(result.error)
            }
            repo = result.repo
            if (result.alreadyExisted === false) {
              options?.onProjectCreated?.()
            }
          } else {
            const environmentId = target.environmentId
            // Queued behind any replayed removal, so a re-add of the same project is never undone.
            repo = await runExclusiveForRuntimeEnvironment(environmentId, async () => {
              const added = (
                await callRuntimeRpc(
                  target,
                  'repo.add',
                  {
                    path,
                    kind,
                    ...(displayName ? { displayName } : {}),
                    ...(kind === 'folder' && options?.allowWindowsDrive
                      ? { allowWindowsDrive: true }
                      : {})
                  },
                  // Adding a repo is the user's act: it may wake an idle-stopped WSL host (#46567).
                  { timeoutMs: 15_000, wake: true }
                )
              ).repo
              clearPendingRuntimeRepoRemoval(environmentId, added.id)
              return added
            })
          }
        } catch (err) {
          const message = errorMessage(err)
          if (kind !== 'git' || !message.includes('Not a valid git repository')) {
            throw err
          }
          if (target.kind !== 'local') {
            const status = await fetchRuntimeAddProjectPathStatus({ target, path })
            if (status?.exists !== true) {
              const hostName = getRuntimeEnvironmentDisplayName(get(), target.environmentId)
              toast.error(
                translate(
                  'auto.store.slices.repos.3be0f7df04',
                  'Cannot open folder on selected runtime'
                ),
                {
                  description: translate(
                    'auto.store.slices.repos.15cf5319ec',
                    '{{path}} was checked on {{hostName}}, but that host did not report a usable folder.',
                    { path, hostName }
                  ),
                  duration: ERROR_TOAST_DURATION
                }
              )
              return null
            }
          }
          // Why: folder mode is a capability downgrade (no worktrees/SCM/PRs/checks), so confirm via dialog rather than silently falling back.
          const folder = {
            folderPath: path,
            ...(displayName ? { displayName } : {}),
            ...(target.kind === 'environment' ? { runtimeEnvironmentId: target.environmentId } : {})
          }
          if (options?.onNonGitFolder) {
            options.onNonGitFolder(folder)
          } else {
            get().openModal('confirm-non-git-folder', folder)
          }
          return null
        }
        repo = adoptFromEndpoint(target, { kind: 'repo', row: repo })
        const repoIdentity = getRepoHostIdentity(repo)
        const alreadyAdded = get().repos.some((r) => getRepoHostIdentity(r) === repoIdentity)
        if (alreadyAdded) {
          get().clearOrcaHookTrustForRepo(repo.id, getRepoExecutionHostId(repo), { silent: true })
        }
        set((s) => {
          const existing = s.repos.find((r) => getRepoHostIdentity(r) === repoIdentity)
          if (existing && getRepoKind(existing) === getRepoKind(repo)) {
            return s
          }
          const baseRepos = restoreBaseRepoOrder(s.repos, s.baseRepoOrderIdentities)
          const existingInBase = baseRepos.find((r) => getRepoHostIdentity(r) === repoIdentity)
          const nextBaseRepos = existingInBase
            ? baseRepos.map((r) => (r === existingInBase ? repo : r))
            : [...baseRepos, repo]
          const nextRepos = applyRepoOrderPreservingCurrentRef(
            nextBaseRepos,
            s.repos,
            s.manualRepoOrder,
            s.canonicalProjectOrder
          )
          const hostId = getRepoExecutionHostId(repo)
          return {
            repos: nextRepos,
            baseRepoOrderIdentities: captureBaseRepoOrderIdentities(nextBaseRepos),
            ...mergeProjectCompatibilityForHostRepoChange({
              previous: { projects: s.projects, projectHostSetups: s.projectHostSetups },
              nextRepos,
              hostId
            }),
            folderWorkspacePathStatuses: {}
          }
        })
        if (alreadyAdded) {
          toast.info(translate('auto.store.slices.repos.a8e4b3af5b', 'Project already added'), {
            description: repo.displayName
          })
        } else {
          toast.success(
            isGitRepoKind(repo)
              ? translate('auto.store.slices.repos.8bb3ad7935', 'Project added')
              : translate('auto.store.slices.repos.90d129b48b', 'Folder added'),
            {
              description: repo.displayName
            }
          )
          // Why: the cross-profile advisory applies to SSH-added projects too; the presence lookup already keys on connection/host.
          await warnIfProjectKnownInAnotherProfile(repo, get().activeOrcaProfileId)
          // Why after the set(): the project row carrying the runtime override only exists once the repo is in state.
          void warnIfProjectCrossesWslFilesystemBoundary(
            repo,
            () => window.api.projects.list(),
            get().settings
          )
        }
        return repo
      } catch (err) {
        console.error('Failed to add project:', err)
        const driveRefusal =
          err instanceof RuntimeRpcCallError
            ? readWslHostWindowsDriveRefusal(err.response.error.data)
            : null
        if (driveRefusal) {
          if (options?.onWindowsDriveRefusal) {
            options.onWindowsDriveRefusal(driveRefusal)
          } else {
            showWslHostWindowsDriveRefusal(driveRefusal)
          }
          return null
        }
        showAddProjectFailure(readIpcErrorDetail(err) ?? String(err))
        return null
      }
    },

    addRepo: async () => {
      // Why: the OS folder picker adds a new project on the default host; there is no row yet.
      const state = get()
      const { settings, runtimeEnvironments } = state
      const target = defaultCreationHost(settings)
      const unavailable = selectWslHostEnvironmentUnavailableReason(state)
      const host = oneClickAddHost(target, settings, runtimeEnvironments, {
        connect: unavailable === null,
        statuses: state.wslHostStatuses
      })
      if (host) {
        // Why: Windows' picker reaches a WSL host's distro; add its Linux path on that host (#63243).
        let picked: Awaited<ReturnType<typeof pickDefaultWslHostFolder>>
        try {
          picked = await pickDefaultWslHostFolder(
            host,
            runtimeEnvironments,
            state.wslHostStatuses[host.environmentId],
            unavailable
          )
        } catch (err) {
          console.error('Failed to add project:', err)
          showAddProjectFailure(readIpcErrorDetail(err) ?? String(err))
          return null
        }
        if (picked.kind === 'picked') {
          return get().addRepoPath(picked.linuxPath, undefined, {
            runtimeEnvironmentId: host.environmentId
          })
        }
        if (picked.kind === 'windows-drive') {
          return get().addRepoPath(picked.windowsPath, undefined, { runtimeEnvironmentId: null })
        }
        if (picked.kind === 'none') {
          return null
        }
      }
      if (target.kind !== 'local') {
        // Why: OS folder pickers return client-local paths; remote environments need an explicit host path (Add Project dialog).
        toast.error(
          translate(
            'auto.store.slices.repos.e649269645',
            'Use Add Project to enter a path on the selected host.'
          )
        )
        return null
      }
      const path = await window.api.repos.pickFolder()
      if (!path) {
        return null
      }
      return get().addRepoPath(path)
    },

    addNonGitFolder: async (path, options) => {
      try {
        const hadProjectBeforeAdd = get().repos.length > 0
        const repo = await get().addRepoPath(path, 'folder', options)
        if (!repo) {
          return null
        }
        const onboardingBeforeAdd = await markOnboardingProjectAdded('addedFolder')
        // Why: focus the new folder so the add is visible; lazy-import worktree-activation to avoid a circular module load (it imports the store root).
        const executionHostId =
          options?.runtimeEnvironmentId === undefined
            ? undefined
            : options.runtimeEnvironmentId
              ? toRuntimeExecutionHostId(options.runtimeEnvironmentId)
              : LOCAL_EXECUTION_HOST_ID
        await get().fetchWorktrees(repo.id, executionHostId ? { executionHostId } : undefined)
        if (options?.activateFolder === false) {
          return repo
        }
        const folderWorktree = selectWorktreesByRepo(get())[repo.id]?.find(
          (worktree) => executionHostId === undefined || worktree.hostId === executionHostId
        )
        if (folderWorktree) {
          // Why: lazy-import to avoid a circular module load (the launch graph imports the store root).
          const {
            resolveDismissedOnboardingFolderAgentLaunch,
            revealOnboardingFolderWithAgentLaunch
          } = await import('@/store/onboarding/onboarding-folder-agent-launch')
          // Why: adding the first folder from Landing skips onboarding's completeRepo hook; carry the default agent into the first terminal here.
          const launch = await resolveDismissedOnboardingFolderAgentLaunch({
            worktreeId: folderWorktree.id,
            store: get(),
            onboarding: onboardingBeforeAdd,
            hasExistingProject: hadProjectBeforeAdd,
            executionHostId: executionHostId ?? LOCAL_EXECUTION_HOST_ID
          })
          await revealOnboardingFolderWithAgentLaunch({
            worktreeId: folderWorktree.id,
            executionHostId,
            launch
          })
        }
        return repo
      } catch (err) {
        console.error('Failed to add folder:', err)
        const message = readIpcErrorDetail(err) ?? String(err)
        toast.error(translate('auto.store.slices.repos.b7e14472ae', 'Failed to add folder'), {
          description: message,
          duration: ERROR_TOAST_DURATION
        })
        return null
      }
    }
  }
}
