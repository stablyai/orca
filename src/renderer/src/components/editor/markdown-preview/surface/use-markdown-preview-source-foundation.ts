import { pathSpellingMatcher } from '../../../../../../shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useDiffCommentView } from '../../../diff-comments/use-diff-comment-owner'
import { findOwnedFolder } from '@/store/slices/diff-comments/diff-comment-owner'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { computeEditorFontSize } from '../../../../../../shared/editor/editor-font-zoom'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { isMarkdownComment } from '@/lib/source-control/review/comments/diff-comment-compat'
import { useDocumentImageRuntimeContext } from './use-document-image-runtime-context'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { exceedsMarkdownRichModeSizeLimit } from '../../markdown/render-mode/markdown-rich-size-limit'
import { prewarmMarkdownPreviewLocalImages } from '../links/markdown-preview-local-images'
import type { MarkdownPreviewSearchInstance } from '../search/markdown-preview-search'
import {
  deriveMarkdownPreviewSourceRoot,
  findMarkdownPreviewSourceOpenFile,
  getMarkdownPreviewSourceRelativePath,
  resolveMarkdownPreviewSourceWorktree
} from '../links/markdown-preview-source-routing'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { usePreserveSectionDuringExternalEdit } from '../viewport/usePreserveSectionDuringExternalEdit'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'

export function useMarkdownPreviewSourceFoundation({
  content,
  filePath,
  sourceFileId,
  sourceWorktreeId,
  sourceRuntimeEnvironmentId,
  prewarmImages = true
}: {
  content: string
  filePath: string
  sourceFileId: string | null
  sourceWorktreeId: string | null
  prewarmImages?: boolean
  sourceRuntimeEnvironmentId: string | null | undefined
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const setSearchInputElement = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input
    if (!input) {
      return
    }
    // Why: select the query once on open; match-count updates must not re-select it.
    input.focus()
    input.select()
  }, [])
  const matchesRef = useRef<Range[]>([])
  const [scrollMarks] = useState(createProgrammaticScrollMarks)
  const searchInstanceRef = useRef<MarkdownPreviewSearchInstance>({})
  const lastAppliedInitialAnchorRef = useRef<string | null>(null)
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matchCount, setMatchCount] = useState(0)
  const [searchRevision, setSearchRevision] = useState(0)
  const [activeMatchIndex, setActiveMatchIndex] = useState(-1)
  const isMac = navigator.userAgent.includes('Mac')
  const openFile = appStoreActions.openFile
  const activateMarkdownLink = appStoreActions.activateMarkdownLink
  const openMarkdownPreview = appStoreActions.openMarkdownPreview
  const setMarkdownViewMode = appStoreActions.setMarkdownViewMode
  const frontmatterVisibleByFile = useAppStoreKey('markdownFrontmatterVisible')
  const addDiffComment = appStoreActions.addDiffComment
  const deleteDiffComment = appStoreActions.deleteDiffComment
  const updateDiffComment = appStoreActions.updateDiffComment
  const clearDeliveredDiffComments = appStoreActions.clearDeliveredDiffComments
  const keybindings = useAppStoreKey('keybindings')
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const sourceOpenFile = useAppStoreKey('openFiles', (openFiles) =>
    findMarkdownPreviewSourceOpenFile(openFiles, {
      sourceFileId,
      filePath,
      sourceWorktreeId,
      sourceRuntimeEnvironmentId
    })
  )
  const resolvedSourceWorktreeId = sourceWorktreeId ?? sourceOpenFile?.worktreeId ?? null
  const resolvedSourceRuntimeEnvironmentId =
    sourceRuntimeEnvironmentId !== undefined
      ? sourceRuntimeEnvironmentId
      : sourceOpenFile?.runtimeEnvironmentId
  const sourceWorktree = resolveMarkdownPreviewSourceWorktree(
    worktreesByRepo,
    resolvedSourceWorktreeId,
    filePath
  )
  const sourceRoutingWorktreeId = sourceWorktree?.id ?? resolvedSourceWorktreeId
  // The tab identifies the copy that owns the notes, including folder workspaces without a Git row.
  const { owner: commentOwner, comments: allDiffComments } = useDiffCommentView(
    sourceRoutingWorktreeId,
    sourceOpenFile ?? { runtimeEnvironmentId: resolvedSourceRuntimeEnvironmentId }
  )
  const notesFolderRoot = useAppStore((s) =>
    commentOwner?.kind === 'folder' ? findOwnedFolder(s, commentOwner)?.folderPath || null : null
  )
  const runtimeOwnerId = resolvedSourceRuntimeEnvironmentId?.trim()
  const folderWorkspaceRoot = useAppStore((s) => {
    if (!sourceRoutingWorktreeId) {
      return null
    }
    const scope = parseWorkspaceKey(sourceRoutingWorktreeId)
    if (scope?.type !== 'folder') {
      return null
    }
    const hostId = runtimeOwnerId
      ? toRuntimeExecutionHostId(runtimeOwnerId)
      : sourceOpenFile?.externalSshTargetId
        ? toSshExecutionHostId(sourceOpenFile.externalSshTargetId)
        : (sourceOpenFile?.operationProvenance?.generation.route.executionHostId ??
          getResolvedExecutionHostIdForWorktree(s, sourceRoutingWorktreeId))
    if (!hostId) {
      return null
    }
    const resolved = resolveQualifiedIndexedFolderWorkspace(s, scope.folderWorkspaceId, hostId)
    return resolved.kind === 'selected' ? resolved.value.workspace.folderPath : null
  })
  const hasOutsideWorkspaceAuthority = Boolean(
    sourceOpenFile?.terminalArtifactGrantId ||
    (sourceOpenFile?.externalSshTargetId && sourceOpenFile.relativePath === filePath)
  )
  const worktreeRoot =
    sourceWorktree?.path ??
    folderWorkspaceRoot ??
    (sourceRoutingWorktreeId && !hasOutsideWorkspaceAuthority
      ? deriveMarkdownPreviewSourceRoot(filePath, sourceOpenFile?.relativePath)
      : null)
  const { connectionId: sourceConnectionId, runtimeContext: imageRuntimeContext } =
    useDocumentImageRuntimeContext({
      filePath,
      worktreeId: sourceRoutingWorktreeId,
      worktreeRoot,
      runtimeEnvironmentId: resolvedSourceRuntimeEnvironmentId,
      externalSshTargetId: sourceOpenFile?.externalSshTargetId
    })
  const sourceGeneration = sourceOpenFile?.operationProvenance?.generation
  const sourceAuthority = sourceGeneration?.authority
  const sourceRoute = sourceGeneration?.route
  const parsedSourceRouteHost =
    runtimeOwnerId && sourceRoute?.runtimeEnvironmentId?.trim() === runtimeOwnerId
      ? parseExecutionHostId(sourceRoute.executionHostId)
      : null
  const sourceRuntimeExecutionHostId: ExecutionHostId | undefined =
    runtimeOwnerId &&
    sourceAuthority?.endpoint.kind === 'environment' &&
    sourceAuthority.endpoint.environmentId === runtimeOwnerId &&
    sourceAuthority.at !== 'local'
      ? sourceAuthority.at
      : parsedSourceRouteHost?.kind === 'ssh'
        ? parsedSourceRouteHost.id
        : parsedSourceRouteHost?.kind === 'runtime' &&
            parsedSourceRouteHost.environmentId === runtimeOwnerId
          ? toRuntimeExecutionHostId(runtimeOwnerId)
          : undefined
  const sourceOwner = useMemo<HttpLinkSourceOwner>(
    () =>
      runtimeOwnerId
        ? {
            kind: 'runtime',
            runtimeEnvironmentId: runtimeOwnerId,
            ...(sourceRuntimeExecutionHostId
              ? { executionHostId: sourceRuntimeExecutionHostId }
              : {})
          }
        : sourceConnectionId === undefined
          ? { kind: 'unknown' }
          : sourceConnectionId === null
            ? { kind: 'local' }
            : { kind: 'ssh', connectionId: sourceConnectionId },
    [runtimeOwnerId, sourceConnectionId, sourceRuntimeExecutionHostId]
  )
  const sourceRelativePath = useMemo(() => {
    // The source lookup can fall back to an id alone. Only annotate this exact copy.
    if (
      sourceOpenFile &&
      (sourceOpenFile.filePath !== filePath ||
        sourceOpenFile.worktreeId !== sourceRoutingWorktreeId ||
        (sourceOpenFile.runtimeEnvironmentId ?? null) !==
          (resolvedSourceRuntimeEnvironmentId ?? null))
    ) {
      return null
    }
    const gitPath =
      sourceWorktree && getMarkdownPreviewSourceRelativePath(filePath, sourceWorktree.path)
    if (gitPath !== null || !sourceOpenFile) {
      return gitPath
    }
    // A tab's short path may be relative to another root, so only its full path is trusted as a key.
    return sourceOpenFile.relativePath === filePath
      ? filePath
      : notesFolderRoot && getMarkdownPreviewSourceRelativePath(filePath, notesFolderRoot)
  }, [
    filePath,
    notesFolderRoot,
    resolvedSourceRuntimeEnvironmentId,
    sourceOpenFile,
    sourceRoutingWorktreeId,
    sourceWorktree
  ])
  const markdownComments = useMemo(() => {
    if (sourceRelativePath === null) {
      return []
    }
    const matchesPath = pathSpellingMatcher(
      sourceRelativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(sourceRoutingWorktreeId)
    )
    return (allDiffComments ?? []).filter(
      (comment) => isMarkdownComment(comment) && matchesPath(comment.filePath)
    )
  }, [allDiffComments, sourceRelativePath, sourceRoutingWorktreeId])
  const editorFontZoomLevel = useAppStoreKey('editorFontZoomLevel')
  const editorFontSize = computeEditorFontSize(14, editorFontZoomLevel)
  const isDark = useDocumentDarkTheme()

  const { renderedContent, readingPositionRef } = usePreserveSectionDuringExternalEdit(
    content,
    bodyRef,
    rootRef
  )

  useEffect(() => {
    if (!prewarmImages || exceedsMarkdownRichModeSizeLimit(renderedContent)) {
      return
    }
    const prewarm = prewarmMarkdownPreviewLocalImages(renderedContent, filePath, {
      runtimeContext: imageRuntimeContext
    })
    return prewarm.cancel
  }, [renderedContent, filePath, imageRuntimeContext, prewarmImages])

  return {
    rootRef,
    bodyRef,
    inputRef,
    setSearchInputElement,
    matchesRef,
    scrollMarks,
    searchInstanceRef,
    lastAppliedInitialAnchorRef,
    isSearchOpen,
    setIsSearchOpen,
    query,
    setQuery,
    matchCount,
    setMatchCount,
    searchRevision,
    setSearchRevision,
    activeMatchIndex,
    setActiveMatchIndex,
    isMac,
    openFile,
    activateMarkdownLink,
    openMarkdownPreview,
    setMarkdownViewMode,
    frontmatterVisibleByFile,
    addDiffComment,
    deleteDiffComment,
    updateDiffComment,
    clearDeliveredDiffComments,
    keybindings,
    worktreesByRepo,
    commentOwner,
    notesKnown: allDiffComments !== undefined,
    sourceWorktree,
    sourceRoutingWorktreeId,
    sourceConnectionId,
    sourceOwner,
    worktreeRoot,
    sourceRelativePath,
    markdownComments,
    imageRuntimeContext,
    editorFontSize,
    isDark,
    renderedContent,
    readingPositionRef,
    resolvedSourceRuntimeEnvironmentId
  }
}
