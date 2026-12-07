import fs from 'node:fs/promises'
import path from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { Project, ProjectCreateArgs } from '../../../shared/project/project-types'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import type { ProjectSecretBindingSummary } from '../../../shared/project/secrets/project-secret-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import {
  getHostProjectSecretBindingStore,
  type ProjectSecretsReadinessSummary,
  type SetProjectSecretBindingInput
} from '../../credentials/project-secrets/host-project-secret-binding-store'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../../shared/git/remotes/git-remote-identity'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { isCanonicalPathContained } from '../../runtime/workspaces/task-folder/task-folder-symlink'
import { collectMultiRepoWorkspaceStatus } from '../../runtime/workspaces/source-control/multi-repo-status-aggregator'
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
    async (
      _event,
      args: {
        worktreeId?: string
        workspaceRoot: string
        explicitMembers?: TaskFolderMemberCheckout[]
        discoverNested?: boolean
        maxDepth?: number
        ignoreRelativePaths?: string[]
      }
    ): Promise<MultiRepoWorkspaceStatusSnapshot> => {
      const { getAllowedRoots } = await import('../filesystem/access/filesystem-allowed-roots')
      const allowedRoots = await getAllowedRoots(store)
      const canonicalRoots = (
        await Promise.all(allowedRoots.map((root) => fs.realpath(root).catch(() => null)))
      ).filter((root): root is string => root !== null)
      const authorizeAsync = async (
        candidate: string,
        options?: { allowMissing?: boolean; allowSymlinkLeaf?: boolean }
      ): Promise<string | null> => {
        const stat = await fs.lstat(candidate).catch(() => null)
        if (!stat) {
          if (options?.allowMissing) {
            return null
          }
          throw new Error('Access denied: path does not exist')
        }
        if (!options?.allowSymlinkLeaf && (stat.isSymbolicLink() || !stat.isDirectory())) {
          throw new Error('Access denied: path is not a real directory')
        }
        const real = await fs.realpath(candidate).catch(() => null)
        if (!real) {
          throw new Error('Access denied: path could not be resolved')
        }
        if (options?.allowSymlinkLeaf) {
          const targetStat = await fs.stat(real).catch(() => null)
          if (!targetStat || !targetStat.isDirectory()) {
            throw new Error('Access denied: path is not a directory')
          }
        }
        const allowed = canonicalRoots.some((root) => isCanonicalPathContained(real, root))
        if (!allowed) {
          throw new Error('Access denied: path is outside authorized workspace roots')
        }
        return real
      }

      const authorizeMembers = async (
        members: readonly TaskFolderMemberCheckout[] | undefined
      ): Promise<TaskFolderMemberCheckout[] | undefined> => {
        if (!members) {
          return undefined
        }
        const results = await Promise.all(
          members
            .filter((member) => member.kind === 'git')
            .map(async (member) => {
              const authorized = await authorizeAsync(member.checkoutPath, { allowMissing: true })
              // Preserve the caller's checkoutPath spelling so symlinked ancestors (e.g. /var -> /private/var)
              // still match WorktreeMeta.taskFolderMembers and anchorCheckoutPath in Source Control actions.
              return authorized ? member : null
            })
        )
        return results.filter((entry): entry is TaskFolderMemberCheckout => entry !== null)
      }

      if (args.worktreeId) {
        const meta = readWorktreeMetaForHost(store, args.worktreeId, LOCAL_EXECUTION_HOST_ID)
        if (!meta?.taskFolderRoot) {
          throw new Error('Workspace metadata not found on local host')
        }
        await authorizeAsync(meta.taskFolderRoot)
        const authorizedMembers = await authorizeMembers(meta.taskFolderMembers)
        return collectMultiRepoWorkspaceStatus({
          workspaceRoot: meta.taskFolderRoot,
          explicitMembers: authorizedMembers,
          discoverNested: args.discoverNested,
          discoveryOptions: {
            authorizedRoots: canonicalRoots,
            ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
            ...(args.ignoreRelativePaths ? { ignoreRelativePaths: args.ignoreRelativePaths } : {})
          }
        })
      }
      // Plain folder workspaces may be registered via a symlink path; authorize its canonical target.
      await authorizeAsync(args.workspaceRoot, { allowSymlinkLeaf: true })
      const authorizedMembers = await authorizeMembers(args.explicitMembers)
      return collectMultiRepoWorkspaceStatus({
        workspaceRoot: path.resolve(args.workspaceRoot),
        explicitMembers: authorizedMembers,
        discoverNested: args.discoverNested,
        discoveryOptions: {
          authorizedRoots: canonicalRoots,
          ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
          ...(args.ignoreRelativePaths ? { ignoreRelativePaths: args.ignoreRelativePaths } : {})
        }
      })
    }
  )

  ipcMain.handle(
    'projects:listSecretBindings',
    (_event, args: { projectId: string }): Promise<ProjectSecretBindingSummary[]> => {
      return secretStore.listSummaries(args.projectId)
    }
  )

  ipcMain.handle(
    'projects:setSecretBinding',
    (_event, args: SetProjectSecretBindingInput): Promise<ProjectSecretBindingSummary> => {
      const project = store.getProjects().find((entry) => entry.id === args.projectId)
      return secretStore.setBinding(args, project?.config?.secretConnectors ?? {})
    }
  )

  ipcMain.handle(
    'projects:deleteSecretBinding',
    (_event, args: { projectId: string; name: string }): Promise<boolean> => {
      return secretStore.deleteBinding(args.projectId, args.name)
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
      return secretStore.checkReadiness({
        ...args,
        connectors: project?.config?.secretConnectors
      })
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
      args: { worktreeId: string; memberRootPath: string }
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
