import { REPO_CLONE_CANCEL_METHODS } from './repo-clone-cancel-methods'
import { defineMethod } from '../../core'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isRepoHidden } from '../../../../../shared/project/catalog/hidden-projects'
import { resolveReplySnapshot } from '../../workspace-client-views/content-snapshot-id'
import { PROJECT_GROUP_METHODS } from './project-group-rpc-methods'
import { PROJECT_RUNTIME_METHODS } from './project-runtime-rpc-methods'
import { FOLDER_WORKSPACE_METHODS } from '../workspaces/folder-workspace'
import {
  projectRepoSearchRefsForClient,
  repoSearchRefSelectorForm
} from './repo-search-ref-projection'
import {
  RepoIssueCommandRead,
  RepoSelector,
  RepoWithHost
} from '../../../../../shared/rpc-contract/github/github-repo-target-params'
import { hostQualifiedRepoSelector } from '../../../workspaces/catalog/runtime-repo-selector'
import { repoHooksCheckIsBackground } from '../../../../../shared/workspace-setup/hooks/repo-hooks-check-wake'
import {
  projectRepoResultVisibilityForClient,
  projectRepoVisibilityForClient
} from '../../workspace-client-views/repo-visibility-projection'
import {
  RepoClone,
  RepoCreate,
  RepoHooksCheck,
  RepoHooksRead,
  RepoIssueCommandWrite,
  RepoList,
  RepoPath,
  RepoReorder,
  RepoSearchRefs,
  RepoSetBaseRef,
  RepoSetCommitIdentity,
  RepoSetHidden,
  RepoSparsePresetRemove,
  RepoSparsePresetSave,
  RepoUpdate
} from '../../../../../shared/rpc-contract/projects/repo-params'
import { RepoAddRemote } from '../../../../../shared/rpc-contract/ssh/ssh-params'

export const REPO_METHODS = [
  defineMethod({
    name: 'repo.list',
    permission: 'workspace',
    params: RepoList,
    handler: (params, context) => {
      context.runtime.enrichMissingRepoGitRemoteIdentities?.()
      const reply = {
        repos: context.runtime
          .listVisibleRepos()
          .map((repo) => projectRepoVisibilityForClient(repo, context)),
        // Image icons' ids for sidebarInputs.repoIcons: a phone draws no https image itself.
        repoIconIds: context.runtime.repoIconDataUrls.idsByRepo()
      }
      return resolveReplySnapshot(reply, params.afterSnapshotId)
    }
  }),
  ...PROJECT_RUNTIME_METHODS,
  ...PROJECT_GROUP_METHODS,
  ...FOLDER_WORKSPACE_METHODS,
  defineMethod({
    name: 'repo.sparsePresets',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => ({
      presets: await runtime.listSparsePresets(params.repo)
    })
  }),
  defineMethod({
    name: 'repo.saveSparsePreset',
    permission: 'workspace',
    params: RepoSparsePresetSave,
    handler: async (params, { runtime }) => ({
      preset: await runtime.saveSparsePreset(params.repo, {
        ...(params.id ? { id: params.id } : {}),
        name: params.name,
        directories: params.directories
      })
    })
  }),
  defineMethod({
    name: 'repo.removeSparsePreset',
    permission: 'workspace',
    params: RepoSparsePresetRemove,
    handler: async (params, { runtime }) => {
      await runtime.removeSparsePreset(params.repo, params.presetId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: 'repo.add',
    permission: 'workspace',
    params: RepoPath,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.addRepo(params.path, params.kind, undefined, params.displayName),
        context
      )
    })
  }),
  // Use a new ssh.target-management.v1 method: old repo.add would strip the target and register the path locally.
  defineMethod({
    name: 'repo.addRemote',
    permission: 'workspace',
    params: RepoAddRemote,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(await context.runtime.addSshRepo(params), context)
    })
  }),
  defineMethod({
    name: 'repo.create',
    permission: 'workspace',
    params: RepoCreate,
    handler: async (params, context) =>
      projectRepoResultVisibilityForClient(
        await context.runtime.createRepo(params.parentPath, params.name, params.kind),
        context
      )
  }),
  // Older hosts answer method_not_found; clients then fall back to <host home>/orca/projects.
  defineMethod({
    name: 'repo.defaultCreateParent',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => ({ parentPath: runtime.getDefaultCreateProjectParent() })
  }),
  defineMethod({
    name: 'repo.gitAvailable',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => ({ available: await runtime.isGitAvailable() })
  }),
  defineMethod({
    name: 'repo.clone',
    permission: 'workspace',
    params: RepoClone,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.cloneRepo(
          params.url,
          params.destination,
          undefined,
          params.folderName
        ),
        context
      )
    })
  }),
  ...REPO_CLONE_CANCEL_METHODS,
  defineMethod({
    name: 'repo.checkCloneTarget',
    permission: 'workspace',
    params: RepoClone,
    handler: async (params, { runtime }) => ({ target: await runtime.checkCloneTarget(params) })
  }),
  defineMethod({
    name: 'repo.show',
    permission: 'workspace',
    params: RepoWithHost,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.showRepo(hostQualifiedRepoSelector(params.repo, params.repoHostId)),
        context
      )
    })
  }),
  defineMethod({
    name: 'repo.update',
    permission: 'workspace',
    params: RepoUpdate,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.updateRepo(
          params.repo,
          params.updates as Parameters<typeof context.runtime.updateRepo>[1]
        ),
        context
      )
    })
  }),
  defineMethod({
    name: 'repo.setHidden',
    permission: 'workspace',
    params: RepoSetHidden,
    handler: async (params, context) => {
      const repo = await context.runtime.setRepoHidden(
        hostQualifiedRepoSelector(params.repo, params.repoHostId),
        params.hidden
      )
      return {
        repo: projectRepoVisibilityForClient(repo, context),
        hostId: getRepoExecutionHostId(repo),
        hidden: isRepoHidden(repo)
      }
    }
  }),
  defineMethod({
    name: 'repo.rm',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.removeProject(params.repo)
  }),
  defineMethod({
    name: 'repo.reorder',
    permission: 'workspace',
    params: RepoReorder,
    handler: async (params, { runtime }) => runtime.reorderRepos(params.orderedIds)
  }),
  defineMethod({
    name: 'repo.commitIdentity',
    permission: 'workspace',
    params: RepoWithHost,
    handler: (params, { runtime }) =>
      runtime.repositoryCommitIdentity.read(
        hostQualifiedRepoSelector(params.repo, params.repoHostId)
      )
  }),
  defineMethod({
    name: 'repo.setCommitIdentity',
    permission: 'workspace',
    params: RepoSetCommitIdentity,
    handler: (params, { runtime }) =>
      runtime.repositoryCommitIdentity.write(
        hostQualifiedRepoSelector(params.repo, params.repoHostId),
        params.identity,
        params.expected
      )
  }),
  defineMethod({
    name: 'repo.setBaseRef',
    permission: 'workspace',
    params: RepoSetBaseRef,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.setRepoBaseRef(params.repo, params.ref),
        context
      )
    })
  }),
  defineMethod({
    name: 'repo.baseRefDefault',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.getRepoBaseRefDefault(params.repo)
  }),
  defineMethod({
    name: 'repo.searchRefs',
    permission: 'workspace',
    params: RepoSearchRefs,
    handler: async (params, { runtime, clientCapabilities, signal }) =>
      projectRepoSearchRefsForClient(
        await runtime.searchRepoRefs(
          params.repo,
          params.query,
          params.limit,
          repoSearchRefSelectorForm(clientCapabilities),
          params.namespace,
          signal
        ),
        clientCapabilities
      )
  }),
  defineMethod({
    name: 'repo.hooks',
    permission: 'workspace',
    params: RepoHooksRead,
    handler: async (params, { runtime }) =>
      runtime.getRepoHooks(params.repo, { createSource: params.createSource })
  }),
  defineMethod({
    name: 'repo.hooksCheck',
    permission: 'workspace',
    params: RepoHooksCheck,
    handler: async (params, { runtime }) =>
      runtime.checkRepoHooks(params.repo, {
        background: repoHooksCheckIsBackground(params),
        createSource: params.createSource
      })
  }),
  defineMethod({
    name: 'repo.setupScriptImports',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.inspectRepoSetupScriptImports(params.repo)
  }),
  defineMethod({
    name: 'repo.issueCommandRead',
    permission: 'workspace',
    params: RepoIssueCommandRead,
    handler: async (params, { runtime }) =>
      runtime.readRepoIssueCommand(params.repo, { wakeWslDistro: params.wakeWslDistro })
  }),
  defineMethod({
    name: 'repo.issueCommandWrite',
    permission: 'workspace',
    params: RepoIssueCommandWrite,
    handler: async (params, { runtime }) =>
      runtime.writeRepoIssueCommand(params.repo, params.content, {
        wakeWslDistro: params.wakeWslDistro
      })
  })
]
