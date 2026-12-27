import type { z } from 'zod'
import { BOT_FOLDER_READ, confinedFolderRead } from './files-bot-folder-read'
import { folderConfinedTeammateOf } from '../../../../bots/team-share/teammate-workspace-view'
import { notShared, defineMethod, type RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { FILE_WATCH_METHOD } from './files-watch-method'
import { FILE_MUTATION_METHODS } from './files-mutation-methods'
import { dirListingPageCache } from './files-read-dir-page'
import { FILE_STAGED_SAVE_METHODS } from './files-staged-save-methods'
import {
  assertDirListingWithinRemoteBudget,
  remoteFileContentBudget
} from './files-remote-content-budget'
import { limitQuickOpenSearchReplyBySerializedBytes } from '../../../../../shared/quick-open/quick-open-transport-budget'
import {
  FileOpen,
  WorktreeSelector
} from '../../../../../shared/rpc-contract/filesystem/files-target-params'
import { FILE_TERMINAL_ARTIFACT_METHODS } from './files-terminal-artifact-methods'
import {
  ChatImageRead,
  FilePathsExist,
  HostPathsExist,
  DocPreviewFileRead,
  DocPreviewFileReadChunk,
  FileListAll,
  FileOpenDiff,
  FileOpenTab,
  FilePathSearch,
  FileReadChunk,
  FileDirRead,
  FileTreePath,
  FileUnwatch,
  ResolveTerminalPath,
  ServerDirectoryBrowse
} from '../../../../../shared/rpc-contract/filesystem/files-params'
import { FILE_SEARCH_METHODS } from './files-search-methods'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'

type FileOpenParams = z.infer<typeof FileOpen>

function projectFolderLinkOptions(context: RpcContext): { allowProjectFolderLinks: boolean } {
  return { allowProjectFolderLinks: folderConfinedTeammateOf(context) === null }
}

export const FILE_METHODS = [
  defineMethod({
    name: 'files.list',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: WorktreeSelector,
    handler: async (params, { runtime, signal }) =>
      signal === undefined
        ? runtime.listMobileFiles(params.worktree)
        : runtime.listMobileFiles(params.worktree, { signal })
  }),
  defineMethod({
    name: 'files.searchPaths',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FilePathSearch,
    handler: async (params, { runtime, signal, clientKind, requestId }) => {
      if (params.mode !== 'quick-open') {
        return runtime.searchMobileFilePaths(params.worktree, params.query, params.limit)
      }
      const result = await runtime.searchQuickOpenFilePaths(
        params.worktree,
        params.query,
        params.limit,
        params.excludePaths,
        signal,
        {
          includeIgnored: params.includeIgnored,
          followSymlinks: params.followSymlinks,
          ...(params.allowLegacyIncludeIgnored ? { allowLegacyIncludeIgnored: true } : {})
        }
      )
      const maxContentBytes = remoteFileContentBudget(clientKind, requestId)
      return maxContentBytes === undefined
        ? result
        : limitQuickOpenSearchReplyBySerializedBytes(result, maxContentBytes)
    }
  }),
  defineLayoutWriteMethod({
    name: 'files.open',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileOpenTab,
    handler: async (params, context) => {
      const { runtime } = context
      const navigation = params.navigation ?? 'caller'
      const position =
        params.line === undefined ? undefined : { line: params.line, column: params.column }
      if (params.allowHostPath) {
        const scope = context.callerScope
        if (
          !isAgentRpcCaller(context.caller) ||
          context.plugin ||
          (scope && scope.kind !== 'owner' && (scope.kind !== 'runtime-paired' || scope.browser))
        ) {
          throw new Error('forbidden')
        }
        return runtime.openHostFile(
          (...args) => runtime.resolveTerminalPath(...args),
          params.worktree,
          params.relativePath,
          navigation,
          position
        )
      }
      return runtime.openMobileFile(
        params.worktree,
        params.relativePath,
        navigation,
        position,
        params.allowTaskFolderMembers
      )
    }
  }),
  defineLayoutWriteMethod({
    name: 'files.openDiff',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileOpenDiff,
    handler: async (params, { runtime }) =>
      runtime.openMobileDiff(
        params.worktree,
        params.relativePath,
        params.staged === true,
        params.navigation ?? 'caller',
        params.oldPath || undefined,
        params.allowTaskFolderMembers,
        params.matchTrackedLetterCase
      )
  }),
  defineMethod({
    name: 'files.read',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileOpen,
    handler: confinedFolderRead(async (params: FileOpenParams, context) =>
      context.runtime.readMobileFile(
        params.worktree,
        params.relativePath,
        projectFolderLinkOptions(context)
      )
    )
  }),
  defineMethod({
    name: 'files.readDocPreview',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: DocPreviewFileRead,
    handler: async (params, { runtime, clientKind, requestId }) =>
      runtime.readDocPreviewFile(
        params.worktree,
        params.relativePath,
        params.entryRelativePath,
        params.implicitRootRelativePath,
        params.authorizedRootRelativePaths,
        remoteFileContentBudget(clientKind, requestId)
      )
  }),
  defineMethod({
    name: 'files.readDocPreviewChunk',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: DocPreviewFileReadChunk,
    handler: async (params, { runtime }) =>
      runtime.readDocPreviewChunk(
        params.worktree,
        params.relativePath,
        params.entryRelativePath,
        params.implicitRootRelativePath,
        params.authorizedRootRelativePaths,
        params.offset,
        params.length,
        { media: params.media, streamHtml: params.streamHtml }
      )
  }),
  defineMethod({
    name: 'files.resolveTerminalPath',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: ResolveTerminalPath,
    handler: async (params, { runtime, clientId }) =>
      runtime.resolveTerminalPath(
        params.worktree,
        params.pathText,
        params.cwd ?? null,
        clientId,
        params.terminal ?? null,
        params.crossWorkspace === true,
        params.nativeChatContext ?? null,
        params.existenceOnly === true,
        params.requireAuthorizedRoot === true
      )
  }),
  ...FILE_TERMINAL_ARTIFACT_METHODS,
  defineMethod({
    name: 'files.readPreview',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileOpen,
    handler: confinedFolderRead(async (params: FileOpenParams, context) => {
      const budget = remoteFileContentBudget(context.clientKind, context.requestId)
      return context.runtime.readFileExplorerPreview(
        params.worktree,
        params.relativePath,
        budget,
        projectFolderLinkOptions(context)
      )
    })
  }),
  defineMethod({
    name: 'files.readChatImage',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ChatImageRead,
    handler: async (params, { runtime, clientKind, requestId }) =>
      runtime.readChatImagePreview(
        params.worktree,
        params.path,
        remoteFileContentBudget(clientKind, requestId)
      )
  }),
  defineMethod({
    name: 'files.readChunk',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileReadChunk,
    handler: confinedFolderRead(async (params: z.infer<typeof FileReadChunk>, context) =>
      context.runtime.readFileExplorerChunk(
        params.worktree,
        params.relativePath,
        params.offset,
        params.length,
        projectFolderLinkOptions(context)
      )
    )
  }),
  defineMethod({
    name: 'files.readDir',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileDirRead,
    handler: confinedFolderRead(async (params: z.infer<typeof FileDirRead>, context) => {
      const { runtime, clientKind, requestId, connectionId } = context
      const { allowProjectFolderLinks } = projectFolderLinkOptions(context)
      const list = () =>
        runtime.readFileExplorerDir(params.worktree, params.relativePath, {
          ...(params.followSymlinks === undefined ? {} : { followSymlinks: params.followSymlinks }),
          allowProjectFolderLinks
        })
      const budget = remoteFileContentBudget(clientKind, requestId)
      if (params.after === undefined && params.limit === undefined) {
        return assertDirListingWithinRemoteBudget(await list(), budget)
      }
      const page = await dirListingPageCache.readPage(connectionId, params, list)
      assertDirListingWithinRemoteBudget(page.entries, budget)
      return page
    })
  }),
  defineMethod({
    name: 'files.browseServerDir',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ServerDirectoryBrowse,
    handler: async (params, { runtime }) =>
      runtime.browseServerDir(params.path, { markGitRepos: params.markGitRepos })
  }),
  ...FILE_MUTATION_METHODS,
  ...FILE_STAGED_SAVE_METHODS,
  ...FILE_SEARCH_METHODS,
  defineMethod({
    name: 'files.listAll',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FileListAll,
    handler: async (params, { runtime, clientKind, requestId, signal }) => {
      const maxContentBytes = remoteFileContentBudget(clientKind, requestId)
      return runtime.listRuntimeFiles(params.worktree, {
        ...(params.candidatePaths === undefined ? {} : { candidatePaths: params.candidatePaths }),
        excludePaths: params.excludePaths,
        ...(params.includeIgnored === undefined ? {} : { includeIgnored: params.includeIgnored }),
        ...(params.followSymlinks === undefined ? {} : { followSymlinks: params.followSymlinks }),
        ...(params.maxResults === undefined ? {} : { maxResults: params.maxResults }),
        ...(signal === undefined ? {} : { signal }),
        ...(maxContentBytes === undefined ? {} : { maxContentBytes })
      })
    }
  }),
  defineMethod({
    name: 'files.listMarkdownDocuments',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.listRuntimeMarkdownDocuments(params.worktree)
  }),
  defineMethod({
    name: 'files.pathsExist',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FilePathsExist,
    handler: async (params, { runtime }) =>
      runtime.pathsExistRuntimeFiles(params.worktree, params.relativePaths, {
        allowProjectFolderLinks: true
      })
  }),
  defineMethod({
    name: 'files.hostPathsExist',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: HostPathsExist,
    handler: async (params, { runtime }) =>
      runtime.hostPathsExistRuntimeFiles(params.worktree, params.paths, {
        filesOnly: params.filesOnly === true
      })
  }),
  defineMethod({
    name: 'files.stat',
    ...BOT_FOLDER_READ,
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: { class: 'scoped', hostWindow: 'none' }
    },
    params: FileTreePath,
    handler: confinedFolderRead(async (params: z.infer<typeof FileTreePath>, context) =>
      context.runtime.statRuntimeFile(
        params.worktree,
        params.relativePath,
        projectFolderLinkOptions(context)
      )
    )
  }),
  FILE_WATCH_METHOD,
  defineMethod({
    name: 'files.unwatch',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: FileUnwatch,
    handler: async (params, { runtime }) => {
      await runtime.cleanupSubscriptionAndWait(params.subscriptionId)
      return { unsubscribed: true }
    }
  })
]
