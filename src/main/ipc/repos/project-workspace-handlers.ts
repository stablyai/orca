import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Project, ProjectCreateArgs } from '../../../shared/project/project-types'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import type { ProjectSecretBindingSummary } from '../../../shared/project/secrets/project-secret-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../shared/project/source-control/multi-repo-source-control-types'
import {
  getHostProjectSecretBindingStore,
  type ProjectSecretsReadinessSummary,
  type SetProjectSecretBindingInput
} from '../../credentials/project-secrets/host-project-secret-binding-store'
import { getHostProjectProxyStore } from '../../network/project-proxy/host-project-proxy-store'
import { refreshProjectBrowserProxies } from '../../network/project-proxy/refresh-project-browser-proxies'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../../shared/git/remotes/git-remote-identity'
import {
  collectAuthorizedMultiRepoStatus,
  type MultiRepoStatusRequest
} from '../../runtime/workspaces/source-control/task-folder-workspace-status'
import { runTaskFolderGit } from '../../runtime/workspaces/task-folder/task-folder-git'
import {
  commitCompanionMember,
  getCompanionFileDiff,
  pushCompanionMember
} from '../../runtime/workspaces/task-folder/project-worktree-companion-actions'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'

export function registerProjectWorkspaceHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  ipc: IpcHandleRegistrar
): void {
  const secretStore = getHostProjectSecretBindingStore()

  ipc.handle('projects:create', (_event, args: ProjectCreateArgs): Project => {
    const project = store.parts.projects.createProject(args)
    notifyReposChanged(mainWindow)
    return project
  })

  ipc.handle('projects:deleteStandalone', (_event, args: { projectId: string }): Project | null => {
    const removed = store.parts.projects.deleteStandaloneProject({ projectId: args.projectId })
    if (removed) {
      notifyReposChanged(mainWindow)
    }
    return removed
  })

  ipc.handle(
    'projects:getMultiRepoStatus',
    (_event, args: MultiRepoStatusRequest): Promise<MultiRepoWorkspaceStatusSnapshot> =>
      collectAuthorizedMultiRepoStatus(store, args)
  )

  ipc.handle(
    'projects:listSecretBindings',
    (_event, args: { projectId: string }): Promise<ProjectSecretBindingSummary[]> => {
      return secretStore.listSummaries(args.projectId)
    }
  )

  ipc.handle(
    'projects:setSecretBinding',
    (_event, args: SetProjectSecretBindingInput): Promise<ProjectSecretBindingSummary> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.setBinding(args, project?.config?.secretConnectors ?? {})
    }
  )

  ipc.handle(
    'projects:deleteSecretBinding',
    (_event, args: { projectId: string; name: string }): Promise<boolean> => {
      return secretStore.deleteBinding(args.projectId, args.name)
    }
  )

  ipc.handle('projects:getProxySettings', (_event, args: { projectId: string }) =>
    getHostProjectProxyStore().get(args.projectId)
  )

  ipc.handle(
    'projects:setProxySettings',
    async (
      _event,
      args: {
        projectId: string
        settings: { httpProxyUrl?: string | null; httpProxyBypassRules?: string | null }
      }
    ) => {
      const saved = await getHostProjectProxyStore().set(args.projectId, args.settings)
      await refreshProjectBrowserProxies()
      return saved
    }
  )

  ipc.handle(
    'projects:probeMemberPath',
    async (
      _event,
      args: { path: string }
    ): Promise<{
      path: string
      displayName: string
      kind: 'git' | 'folder'
      gitRemoteIdentity?: GitRemoteIdentity
    }> => {
      const targetPath = path.resolve(args.path)
      let kind: 'git' | 'folder' = 'folder'
      let gitRemoteIdentity: GitRemoteIdentity | undefined
      try {
        const gitStat = await fs.lstat(path.join(targetPath, '.git'))
        if (gitStat.isSymbolicLink() || (!gitStat.isDirectory() && !gitStat.isFile())) {
          throw new Error('Not a real git marker')
        }
        kind = 'git'
        const remoteUrl = (
          await runTaskFolderGit(targetPath, ['config', '--get', 'remote.origin.url']).catch(
            () => ''
          )
        ).trim()
        const canonicalKey = remoteUrl ? normalizeGitRemoteUrl(remoteUrl) : null
        if (canonicalKey) {
          gitRemoteIdentity = { canonicalKey, remoteName: 'origin', remoteUrl }
        }
      } catch {
        kind = 'folder'
      }
      return {
        path: targetPath,
        displayName: path.basename(targetPath) || targetPath,
        kind,
        ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
      }
    }
  )

  ipc.handle(
    'projects:checkSecretsReadiness',
    (
      _event,
      args: { projectId: string; declarations: ProjectSecretDeclaration[]; fresh?: boolean }
    ): Promise<ProjectSecretsReadinessSummary> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.checkReadiness({
        ...args,
        connectors: project?.config?.secretConnectors
      })
    }
  )

  ipc.handle(
    'projects:commitCompanionMember',
    (
      _event,
      args: {
        worktreeId: string
        memberRootPath: string
        message: string
        selectedPaths?: string[]
        expectedStatus?: string
        stageAllIfIndexEmpty?: boolean
      }
    ): Promise<{ commitHash: string; committedStagedOnly: boolean }> => {
      return commitCompanionMember({ store, ...args })
    }
  )

  ipc.handle(
    'projects:pushCompanionMember',
    (
      _event,
      args: Omit<Parameters<typeof pushCompanionMember>[0], 'store'>
    ): Promise<{ branch: string; remote: string; compareUrl: string | null }> => {
      return pushCompanionMember({ store, ...args })
    }
  )

  ipc.handle(
    'projects:getCompanionFileDiff',
    (
      _event,
      args: {
        worktreeId: string
        memberRootPath: string
        filePath: string
        untracked?: boolean
        wakeWslDistro?: boolean
      }
    ): Promise<{ diff: string }> => {
      return getCompanionFileDiff({ store, ...args })
    }
  )
}
