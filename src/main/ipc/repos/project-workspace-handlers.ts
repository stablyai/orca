import fs from 'node:fs/promises'
import path from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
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
import { notifyReposChanged } from './repos-changed-notification'

export function registerProjectWorkspaceHandlers(mainWindow: BrowserWindow, store: Store): void {
  const secretStore = getHostProjectSecretBindingStore()

  ipcMain.handle('projects:create', (_event, args: ProjectCreateArgs): Project => {
    const project = store.createProject(args)
    notifyReposChanged(mainWindow)
    return project
  })

  ipcMain.handle(
    'projects:deleteStandalone',
    (_event, args: { projectId: string }): Project | null => {
      const removed = store.deleteStandaloneProject({ projectId: args.projectId })
      if (removed) {
        notifyReposChanged(mainWindow)
      }
      return removed
    }
  )

  ipcMain.handle(
    'projects:getMultiRepoStatus',
    (_event, args: MultiRepoStatusRequest): Promise<MultiRepoWorkspaceStatusSnapshot> =>
      collectAuthorizedMultiRepoStatus(store, args)
  )

  ipcMain.handle(
    'projects:listSecretBindings',
    (_event, args: { projectId: string }): Promise<ProjectSecretBindingSummary[]> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.listSummaries(args.projectId, project)
    }
  )

  ipcMain.handle(
    'projects:setSecretBinding',
    (_event, args: SetProjectSecretBindingInput): Promise<ProjectSecretBindingSummary> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.setBinding(args, project?.config?.secretConnectors ?? {}, project)
    }
  )

  ipcMain.handle(
    'projects:deleteSecretBinding',
    (_event, args: { projectId: string; name: string }): Promise<boolean> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.deleteBinding(args.projectId, args.name, project)
    }
  )

  ipcMain.handle(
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

  ipcMain.handle(
    'projects:checkSecretsReadiness',
    (
      _event,
      args: { projectId: string; declarations: ProjectSecretDeclaration[]; fresh?: boolean }
    ): Promise<ProjectSecretsReadinessSummary> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.checkReadiness(
        {
          ...args,
          connectors: project?.config?.secretConnectors
        },
        project
      )
    }
  )

  ipcMain.handle(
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

  ipcMain.handle(
    'projects:pushCompanionMember',
    (
      _event,
      args: { worktreeId: string; memberRootPath: string; expectedStatus?: string }
    ): Promise<{ branch: string; remote: string; compareUrl: string | null }> => {
      return pushCompanionMember({ store, ...args })
    }
  )

  ipcMain.handle(
    'projects:getCompanionFileDiff',
    (
      _event,
      args: {
        worktreeId: string
        memberRootPath: string
        filePath: string
        untracked?: boolean
      }
    ): Promise<{ diff: string }> => {
      return getCompanionFileDiff({ store, ...args })
    }
  )
}
