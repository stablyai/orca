import { REPO_CLONE_CANCEL_METHODS } from './repo-clone-cancel-methods'
import { REPO_CREATE_METHODS } from './repo-create-methods'
import { notShared, defineMethod } from '../../core'
import { refuseAgentProjectInStoppedDistro } from './agent-project-stopped-distro'
import { projectRemovalRpcCaller } from '../../callers/rpc-caller-identity'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isRepoHidden } from '../../../../../shared/project/catalog/hidden-projects'
import { projectCatalogIcons } from '../../workspace-client-views/deferred-catalog-icons'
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
import { projectRepoVisibilityForClient } from '../../workspace-client-views/repo-visibility-projection'
import {
  RepoClone,
  RepoCloneTarget,
  RepoHooksCheck,
  RepoHooksRead,
  RepoIssueCommandWrite,
  RepoList,
  RepoPath,
  RepoReorder,
  RepoBaseRefDefault,
  RepoSearchRefs,
  RepoSetBaseRef,
  RepoSetHidden,
  RepoSparsePresetRemove,
  RepoSparsePresetSave,
  RepoUpdate
} from '../../../../../shared/rpc-contract/projects/repo-params'
import { RepoAddRemote } from '../../../../../shared/rpc-contract/ssh/ssh-params'
import { teammateWorkspaceLists } from '../../../../bots/team-share/teammate-workspace-view'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

export const REPO_METHODS = [
  defineMethod({
    name: 'repo.list',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: RepoList,
    handler: async (params, context) => {
      context.runtime.parts.projects.enrichMissingRepoGitRemoteIdentities()
      // Kept before the snapshot id is taken, so a workspace teammate's id is of their own reply.
      const listed = (await teammateWorkspaceLists(context))?.set.repoIds
      const repos = context.runtime.parts.catalog
        .listVisibleRepos()
        .filter((repo) => !listed || listed.has(repo.id))
        .map((repo) => projectRepoVisibilityForClient(repo, context))
      // A workspace teammate can list scoped repos but cannot read the project catalog.
      const { rows, ...icons } = projectCatalogIcons(repos, !listed && params.deferInlineIcons)
      const reply = {
        repos: rows,
        ...icons,
        // Image icons' ids for sidebarInputs.repoIcons: a phone draws no https image itself.
        repoIconIds: listed
          ? Object.fromEntries(
              Object.entries(context.runtime.parts.sidebar.repoIconDataUrls.idsByRepo()).filter(
                ([repoId]) => listed.has(repoId)
              )
            )
          : context.runtime.parts.sidebar.repoIconDataUrls.idsByRepo()
      }
      return resolveReplySnapshot(reply, params.afterSnapshotId)
    }
  }),
  ...PROJECT_RUNTIME_METHODS,
  ...PROJECT_GROUP_METHODS,
  ...FOLDER_WORKSPACE_METHODS,
  defineMethod({
    name: 'repo.sparsePresets',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoSelector,
    handler: async (params, { runtime }) => ({
      presets: await runtime.listSparsePresets(params.repo)
    })
  }),
  defineMethod({
    name: 'repo.saveSparsePreset',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoSparsePresetRemove,
    handler: async (params, { runtime }) => {
      await runtime.removeSparsePreset(params.repo, params.presetId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: 'repo.add',
    ...notShared('workspace'),
    // Add project from the phone (mobile.project-admission.v1): the host's own add and clone rules.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RepoPath,
    handler: async (params, context) => {
      await refuseAgentProjectInStoppedDistro(context, { path: params.path, kind: params.kind })
      return {
        repo: projectRepoVisibilityForClient(
          await context.runtime.addRepo(
            params.path,
            params.kind,
            undefined,
            params.displayName,
            params.allowWindowsDrive === true ? { allowWindowsDrive: true } : undefined
          ),
          context
        )
      }
    }
  }),
  // Use a new ssh.target-management.v1 method: old repo.add would strip the target and register the path locally.
  defineMethod({
    name: 'repo.addRemote',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: RepoAddRemote,
    handler: async (params, context): Promise<RpcResultByMethod['repo.addRemote']> => ({
      repo: projectRepoVisibilityForClient(await context.runtime.addSshRepo(params), context)
    })
  }),
  ...REPO_CREATE_METHODS,
  defineMethod({
    name: 'repo.clone',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RepoClone,
    handler: async ({ url, destination, folderName, displayName }, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.cloneRepo(url, destination, undefined, folderName, displayName),
        context
      )
    })
  }),
  ...REPO_CLONE_CANCEL_METHODS,
  defineMethod({
    name: 'repo.checkCloneTarget',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: RepoCloneTarget,
    handler: async (params, { runtime }) => ({ target: await runtime.checkCloneTarget(params) })
  }),
  defineMethod({
    name: 'repo.show',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoSelector,
    handler: async (params, context) =>
      context.runtime.removeProject(params.repo, projectRemovalRpcCaller(context))
  }),
  defineMethod({
    name: 'repo.reorder',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: RepoReorder,
    handler: async (params, { runtime }) => runtime.reorderRepos(params.orderedIds)
  }),
  defineMethod({
    name: 'repo.setBaseRef',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoBaseRefDefault,
    handler: async (params, { runtime }) =>
      runtime.getRepoBaseRefDefault(params.repo, { wakeWslDistro: params.wakeWslDistro === true })
  }),
  defineMethod({
    name: 'repo.searchRefs',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoSearchRefs,
    handler: async (params, { runtime, clientCapabilities, signal }) =>
      projectRepoSearchRefsForClient(
        await runtime.parts.projects.searchRepoRefs(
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
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoHooksRead,
    handler: async (params, { runtime }) =>
      runtime.getRepoHooks(hostQualifiedRepoSelector(params.repo, params.repoHostId), {
        createSource: params.createSource
      })
  }),
  defineMethod({
    name: 'repo.hooksCheck',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoHooksCheck,
    handler: async (params, { runtime }) =>
      runtime.checkRepoHooks(params.repo, {
        background: repoHooksCheckIsBackground(params),
        createSource: params.createSource
      })
  }),
  defineMethod({
    name: 'repo.setupScriptImports',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.inspectRepoSetupScriptImports(params.repo)
  }),
  defineMethod({
    name: 'repo.issueCommandRead',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoIssueCommandRead,
    handler: async (params, { runtime }) =>
      runtime.readRepoIssueCommand(params.repo, { wakeWslDistro: params.wakeWslDistro })
  }),
  defineMethod({
    name: 'repo.issueCommandWrite',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoIssueCommandWrite,
    handler: async (params, { runtime }) =>
      runtime.writeRepoIssueCommand(params.repo, params.content, {
        wakeWslDistro: params.wakeWslDistro
      })
  }),
  // An older host would ignore a `kind` param and return or overwrite the issue command.
  defineMethod({
    name: 'repo.reviewCommandRead',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: RepoIssueCommandRead,
    handler: async (params, { runtime }) =>
      runtime.readRepoIssueCommand(params.repo, { wakeWslDistro: params.wakeWslDistro }, 'review')
  }),
  defineMethod({
    name: 'repo.reviewCommandWrite',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: RepoIssueCommandWrite,
    handler: async (params, { runtime }) =>
      runtime.writeRepoIssueCommand(
        params.repo,
        params.content,
        { wakeWslDistro: params.wakeWslDistro },
        'review'
      )
  })
]
