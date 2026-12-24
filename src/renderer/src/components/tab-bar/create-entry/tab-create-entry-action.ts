import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { joinPath } from '@/lib/path'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { createRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  DEFAULT_SEARCH_ENGINE,
  type SearchEngine,
  type SearchUrlOptions
} from '../../../../../shared/browser/navigation/browser-url'
import { errorMessage } from '../../../../../shared/errors/error-message'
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
import {
  TabEntrySelectionRequired,
  getTabEntryCannotOpenDirectoryMessage,
  getTabEntryFileNoLongerExistsMessage,
  getTabEntryNoActiveWorktreeMessage,
  getTabEntryParentNotDirectoryMessage
} from './tab-create-entry-copy'
import {
  type TabEntryFileContext,
  getNetworkTabRequest,
  isNetworkTabEntry,
  unlistedLocalDomainFile
} from './tab-create-entry-browser-request'
import {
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

export type TabEntryOperations = {
  createRuntimePath: typeof createRuntimePath
  openWorkspaceBrowserTab: typeof openWorkspaceBrowserTab
  openHtmlFilePreview: typeof openHtmlFilePreview
  openFile: (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options?: { preview?: boolean; targetGroupId?: string }
  ) => void
  statRuntimePath: typeof statRuntimePath
  statUserOpenedPath: typeof statUserOpenedPath
  assertAbsolutePathAllowed: () => void
}

type OpenTabEntryWithOperationsArgs = TabCreateEntryArgs & {
  getFileContext: () => TabEntryFileContext
  allowAbsolutePaths: boolean
  localPlatform: TabEntryLocalPlatform
  searchEngine: SearchEngine
  searchUrlOptions?: SearchUrlOptions
  operations: TabEntryOperations
}

function isExistsError(error: unknown): boolean {
  return /\bEEXIST\b|already exists|file exists/i.test(errorMessage(error))
}

async function createParentDirectoriesForNewFile(args: {
  context: RuntimeFileOperationArgs
  operations: TabEntryOperations
  relativePath: string
  worktreePath: string
}): Promise<void> {
  const directorySegments = args.relativePath.split('/').slice(0, -1)
  let currentPath = args.worktreePath

  for (const segment of directorySegments) {
    currentPath = joinPath(currentPath, segment)
    try {
      // Authorize each parent before creating the next nested directory.
      await args.operations.createRuntimePath(args.context, currentPath, 'directory')
    } catch (error) {
      if (!isExistsError(error)) {
        throw error
      }
      const stat = await args.operations.statRuntimePath(args.context, currentPath)
      if (!stat.isDirectory) {
        throw new Error(getTabEntryParentNotDirectoryMessage(currentPath))
      }
    }
  }
}

async function openExistingFile(args: {
  assertCurrent: () => void
  implicitLocalPath: boolean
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
    { preview: false, targetGroupId: args.groupId }
  )
}

export async function openTabEntryWithOperations({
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

  const { worktreePath, runtimeContext, assertCurrent } = getFileContext()

  if (classification.kind === 'absolute-file') {
    if (!allowAbsolutePaths) {
      throw new Error(getTabEntryAbsolutePathRemoteBlockedMessage())
    }
    await openAbsoluteTabEntryFile({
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

  if (classification.kind === 'new-file') {
    const filePath = joinPath(worktreePath, classification.relativePath)
    try {
      await createParentDirectoriesForNewFile({
        context: runtimeContext,
        operations,
        relativePath: classification.relativePath,
        worktreePath
      })
      await operations.createRuntimePath(runtimeContext, filePath, 'file')
    } catch (error) {
      if (!isExistsError(error)) {
        throw error
      }
    }
  }
  await openExistingFile({
    assertCurrent,
    implicitLocalPath,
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
  const allowAbsolutePaths = getTabEntryAllowAbsolutePaths(state, args.worktreeId)
  const localPlatform = getRendererAppPlatform() === 'win32' ? 'windows' : 'posix'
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
      openWorkspaceBrowserTab,
      openHtmlFilePreview,
      openFile: state.openFile,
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
