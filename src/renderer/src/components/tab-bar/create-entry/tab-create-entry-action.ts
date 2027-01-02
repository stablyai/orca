import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { openQuickOpenFile } from '@/components/file-actions/quick-open/quick-open-file-navigation'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { isUncHostAccessCancelledError } from '#shared/file-access/local-file-access'
import { joinPath } from '@/lib/path'
import { createRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  isMissingRuntimePathError,
  statRuntimePath
} from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { findLonePaneSourceGroupId } from '@/store/slices/tabs/lone-pane-split-source'
import {
  DEFAULT_SEARCH_ENGINE,
  type SearchEngine,
  type SearchUrlOptions
} from '#shared/browser/navigation/browser-url'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import {
  classifyTabEntryQuery,
  getTabEntryAbsolutePathRemoteBlockedMessage,
  type TabEntryActionClassification,
  type TabEntryOptionsContext
} from './tab-create-entry-classifier'
import {
  ensureListedDomainParserLoaded,
  getHostClassificationReadiness,
  needsLocalDomainFileCheck
} from './tab-create-entry-url-classification'
import { openAbsoluteTabEntryFile } from './tab-create-entry-absolute-file'
import { createTabEntryFile } from './tab-create-entry-new-file'
import {
  TabEntrySelectionRequired,
  getTabEntryCannotOpenDirectoryMessage,
  getTabEntryFileNoLongerExistsMessage,
  getTabEntryFileNotFoundMessage,
  getTabEntryNoActiveWorktreeMessage
} from './tab-create-entry-copy'
import {
  type TabEntryFileContext,
  getNetworkTabRequest,
  isNetworkTabEntry,
  unlistedLocalDomainFile
} from './tab-create-entry-browser-request'
import {
  getTabEntryAbsolutePathPolicy,
  getTabEntryAllowAbsolutePaths,
  getTabEntryFileOperationContext
} from './tab-create-entry-local-path'
import type { TabEntryLocalPlatform } from './tab-create-entry-path-validation'

import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { openHtmlFilePreview } from '@/lib/browser/documents/open-html-file-preview'
import { selectFileListWorktree } from '@/store/workspaces/selection/known-worktree-selection'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'

export type TabCreateEntryArgs = {
  classification?: TabEntryActionClassification
  explicitSelection?: boolean
  isCurrent?: () => boolean
  query: string
  worktreeId: string
  groupId: string
  fileList: RuntimeFileListState
}

type TabEntryOperations = {
  createRuntimePath: typeof createRuntimePath
  openWorkspaceBrowserTab: typeof openWorkspaceBrowserTab
  openHtmlFilePreview: typeof openHtmlFilePreview
  openFile: (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options?: { preview?: boolean; targetGroupId?: string; newlyCreated?: boolean }
  ) => void
  statRuntimePath: typeof statRuntimePath
  statUserOpenedPath: typeof statUserOpenedPath
  assertAbsolutePathAllowed: () => void
}

type OpenTabEntryWithOperationsArgs = TabCreateEntryArgs & {
  getFileContext: () => TabEntryFileContext
  allowAbsolutePaths: boolean
  localPlatform: TabEntryLocalPlatform | undefined
  searchEngine: SearchEngine
  searchUrlOptions?: SearchUrlOptions
  operations: TabEntryOperations
}

async function openExistingFile(args: {
  assertCurrent: () => void
  implicitLocalPath: boolean
  newlyCreated: boolean
  isCurrent?: () => boolean
  context: RuntimeFileOperationArgs
  groupId: string
  operations: TabEntryOperations
  relativePath: string
  worktreeId: string
  worktreePath: string
}): Promise<void> {
  const filePath = joinPath(args.worktreePath, args.relativePath)
  let stat: Awaited<ReturnType<typeof statRuntimePath>>
  try {
    stat = await args.operations.statRuntimePath(args.context, filePath)
  } catch {
    throw args.implicitLocalPath
      ? new TabEntrySelectionRequired()
      : new Error(getTabEntryFileNoLongerExistsMessage(args.relativePath))
  }
  if (args.isCurrent && !args.isCurrent()) {
    return
  }
  args.assertCurrent()
  if (stat.isDirectory) {
    throw args.implicitLocalPath
      ? new TabEntrySelectionRequired()
      : new Error(getTabEntryCannotOpenDirectoryMessage(args.relativePath))
  }
  args.operations.openFile(
    {
      filePath,
      relativePath: args.relativePath,
      worktreeId: args.worktreeId,
      language: detectLanguage(args.relativePath),
      mode: 'edit'
    },
    { preview: false, targetGroupId: args.groupId, newlyCreated: args.newlyCreated }
  )
}

async function openTabEntryWithOperations({
  allowAbsolutePaths,
  classification: selectedClassification,
  explicitSelection,
  isCurrent,
  fileList,
  groupId,
  localPlatform,
  operations,
  query,
  getFileContext,
  searchEngine,
  searchUrlOptions,
  worktreeId
}: OpenTabEntryWithOperationsArgs): Promise<void> {
  const entryContext: TabEntryOptionsContext = { allowAbsolutePaths, localPlatform, searchEngine }
  const domainReadiness = getHostClassificationReadiness(query.trim())
  const checksAmbiguousHost =
    !selectedClassification ||
    selectedClassification.kind === 'new-file' ||
    selectedClassification.kind === 'search'
  if (checksAmbiguousHost && domainReadiness === 'loading') {
    if (fileList.loading) {
      // Never bypass settled workspace file ranking to open an external host while the file index is still loading.
      return
    }
    await ensureListedDomainParserLoaded()
  }
  const reclassifyForUnreadyHost =
    checksAmbiguousHost && (domainReadiness === 'loading' || domainReadiness === 'failed')
  let classification =
    !reclassifyForUnreadyHost && selectedClassification
      ? selectedClassification
      : classifyTabEntryQuery(query, fileList, entryContext)
  if (classification.kind === 'empty' || classification.kind === 'blocked') {
    throw new Error(classification.message)
  }

  if (classification.kind === 'file-url') {
    operations.openHtmlFilePreview({
      filePath: classification.filePath,
      ...(classification.hash ? { hash: classification.hash } : {}),
      worktreeId,
      targetGroupId: groupId
    })
    return
  }

  const implicitLocalPath =
    !explicitSelection &&
    isNetworkTabEntry(classification) &&
    needsLocalDomainFileCheck(query.trim())
  if (implicitLocalPath) {
    const file = await unlistedLocalDomainFile(query, fileList, getFileContext)
    if (isCurrent && !isCurrent()) {
      return
    }
    classification = file ?? classification
  }
  if (isNetworkTabEntry(classification)) {
    await operations.openWorkspaceBrowserTab(
      getNetworkTabRequest(classification, { worktreeId, groupId }, searchUrlOptions)
    )
    return
  }

  const memberReason = workspaceMemberReason(useAppStore.getState(), worktreeId)
  if (classification.kind === 'new-file' && memberReason) {
    throw new Error(memberReason)
  }
  const { worktreePath, runtimeContext, assertCurrent } = getFileContext()

  if (classification.kind === 'absolute-file' && !allowAbsolutePaths) {
    throw new Error(getTabEntryAbsolutePathRemoteBlockedMessage())
  }
  if (classification.kind !== 'new-file' && classification.location) {
    const path =
      classification.kind === 'absolute-file'
        ? classification.filePath
        : classification.relativePath
    try {
      await openQuickOpenFile(
        path,
        worktreeId,
        worktreePath,
        classification.location,
        query,
        () => {
          if (isCurrent?.() === false) {
            throw new Error('New tab selection was cancelled.')
          }
        },
        { targetGroupId: groupId }
      )
    } catch (error) {
      if (isUncHostAccessCancelledError(error)) {
        return
      }
      throw isMissingRuntimePathError(error)
        ? new Error(getTabEntryFileNotFoundMessage(path))
        : error
    }
    return
  }

  if (classification.kind === 'absolute-file') {
    await openAbsoluteTabEntryFile({
      assertCurrent: () => {
        if (isCurrent?.() === false) {
          throw new Error('New tab selection was cancelled.')
        }
        assertCurrent()
      },
      context: runtimeContext,
      groupId,
      operations,
      filePath: classification.filePath,
      localPlatform,
      worktreeId,
      worktreePath
    })
    return
  }

  const newlyCreated =
    classification.kind === 'new-file' &&
    (await createTabEntryFile({
      context: runtimeContext,
      operations,
      relativePath: classification.relativePath,
      worktreePath
    }))
  await openExistingFile({
    assertCurrent,
    implicitLocalPath,
    newlyCreated,
    // An accepted create may already have changed the workspace.
    isCurrent: classification.kind === 'new-file' ? undefined : isCurrent,
    context: runtimeContext,
    groupId,
    operations,
    relativePath: classification.relativePath,
    worktreeId,
    worktreePath
  })
}

export async function openTabBarEntry(args: TabCreateEntryArgs): Promise<void> {
  const state = useAppStore.getState()
  const searchUrlOptions = { kagiSessionLink: state.browserKagiSessionLink }
  const { allowAbsolutePaths, platform: localPlatform } = getTabEntryAbsolutePathPolicy(
    state,
    args.worktreeId
  )
  // Why: once split, a panel's own + opens in that panel; a lone pane's + still opens beside it.
  const placement = {
    placementFixed: findLonePaneSourceGroupId(state, args.worktreeId, args.groupId) === null
  }
  await openTabEntryWithOperations({
    ...args,
    getFileContext: () => {
      const worktreePath = workspaceFileRoot(selectFileListWorktree(state, args.worktreeId))
      if (!worktreePath) {
        throw new Error(getTabEntryNoActiveWorktreeMessage())
      }
      const provenance = captureEditorFileOperationProvenance(
        state,
        args.worktreeId,
        undefined,
        false
      )
      return {
        worktreePath,
        runtimeContext: getTabEntryFileOperationContext(state, args.worktreeId, worktreePath),
        assertCurrent: () => {
          assertEditorFileOperationCurrent(useAppStore.getState(), args.worktreeId, provenance)
        }
      }
    },
    allowAbsolutePaths,
    localPlatform,
    searchEngine: state.browserDefaultSearchEngine ?? DEFAULT_SEARCH_ENGINE,
    searchUrlOptions,
    operations: {
      createRuntimePath,
      openWorkspaceBrowserTab: (request) => openWorkspaceBrowserTab({ ...request, ...placement }),
      openHtmlFilePreview: (request) => openHtmlFilePreview({ ...request, ...placement }),
      openFile: (file, options) => state.openFile(file, { ...options, ...placement }),
      statRuntimePath,
      statUserOpenedPath,
      assertAbsolutePathAllowed: () => {
        if (!getTabEntryAllowAbsolutePaths(useAppStore.getState(), args.worktreeId)) {
          throw new Error(getTabEntryAbsolutePathRemoteBlockedMessage())
        }
      }
    }
  })
}
