import { Fragment, useEffect, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { captureEditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { extractIpcErrorMessage } from '@/lib/editor/file-operations/rename-file'
import { joinPath } from '@/lib/path'
import { useAppStore } from '@/store/index'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { toSshExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { EditorHeaderPathDirectoryMenu } from './EditorHeaderPathDirectoryMenu'
import {
  joinEditorHeaderPathEntry,
  listEditorHeaderDirectory,
  openEditorHeaderPathFile,
  type EditorHeaderDirectoryListing
} from './editor-header-path-directory'
import {
  getEditorHeaderPathPreviewSuffix,
  getEditorHeaderPathSegments,
  resolveEditorHeaderDirectoryAbsolutePath,
  type EditorHeaderPathSegment
} from './editor-header-path-segments'

type EditorHeaderPathBreadcrumbsProps = {
  activeFile: OpenFile
  pathTitle: string
}

type ListingState = {
  segmentId: string
  directoryAbsolutePath: string
  directoryRelativePath: string
  ownerResolutionError: string | null
  ownerFile: Pick<
    OpenFile,
    'worktreeId' | 'runtimeEnvironmentId' | 'externalSshTargetId' | 'operationProvenance'
  >
}

export function EditorHeaderPathBreadcrumbs({
  activeFile,
  pathTitle
}: EditorHeaderPathBreadcrumbsProps): React.JSX.Element {
  const t = useTranslate()
  const worktree = useWorktreeById(activeFile.worktreeId)
  const worktreePath = worktree?.path ?? null
  const openFile = useAppStore((state) => state.openFile)
  const openMarkdownPreview = useAppStore((state) => state.openMarkdownPreview)
  const activeGroupId = useAppStore((state) => state.activeGroupIdByWorktree[activeFile.worktreeId])
  const segments = getEditorHeaderPathSegments(activeFile) ?? []
  const previewSuffix = getEditorHeaderPathPreviewSuffix(activeFile)
  const [listing, setListing] = useState<ListingState | null>(null)
  const [loadState, setLoadState] = useState<EditorHeaderDirectoryListing | { status: 'loading' }>({
    status: 'loading'
  })

  useEffect(() => {
    const closeListing = (): void => setListing(null)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeListing)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeListing)
  }, [])

  useEffect(() => {
    if (!listing) {
      return
    }
    if (listing.ownerResolutionError !== null) {
      setLoadState({ status: 'error', message: listing.ownerResolutionError })
      return
    }
    let cancelled = false
    setLoadState({ status: 'loading' })
    void listEditorHeaderDirectory(
      listing.ownerFile,
      worktreePath,
      listing.directoryAbsolutePath
    ).then((result) => {
      if (!cancelled) {
        setLoadState(result)
      }
    })
    return () => {
      cancelled = true
    }
  }, [listing, worktreePath])

  const openListing = (segment: EditorHeaderPathSegment): void => {
    setLoadState({ status: 'loading' })
    // Snapshot owner provenance on menu open and retain any capture failure so reads never retry live resolution.
    let operationProvenance = activeFile.operationProvenance
    let ownerResolutionError: string | null = null
    if (!operationProvenance) {
      try {
        operationProvenance = captureEditorFileOperationProvenance(
          useAppStore.getState(),
          activeFile.worktreeId,
          activeFile.runtimeEnvironmentId,
          activeFile.runtimeEnvironmentId !== undefined,
          activeFile.externalSshTargetId
            ? toSshExecutionHostId(activeFile.externalSshTargetId)
            : undefined
        )
      } catch (error) {
        ownerResolutionError = extractIpcErrorMessage(
          error,
          t(
            'auto.components.editor.EditorPanelHeaderPath.7e2c1a9b04',
            'Could not list this folder.'
          )
        )
      }
    }
    setListing({
      segmentId: segment.id,
      directoryRelativePath: segment.relativeDirectoryPath,
      ownerResolutionError,
      ownerFile: {
        worktreeId: activeFile.worktreeId,
        runtimeEnvironmentId: activeFile.runtimeEnvironmentId,
        externalSshTargetId: activeFile.externalSshTargetId,
        operationProvenance
      },
      directoryAbsolutePath: resolveEditorHeaderDirectoryAbsolutePath(
        activeFile,
        worktreePath,
        segment.relativeDirectoryPath
      )
    })
  }

  const handleSelectEntry = (entry: DirEntry): void => {
    if (!listing) {
      return
    }
    if (listing.ownerResolutionError !== null) {
      setLoadState({ status: 'error', message: listing.ownerResolutionError })
      return
    }
    if (entry.isDirectory) {
      setLoadState({ status: 'loading' })
      setListing({
        ...listing,
        directoryRelativePath: listing.directoryRelativePath
          ? `${listing.directoryRelativePath}/${entry.name}`
          : entry.name,
        directoryAbsolutePath: joinPath(listing.directoryAbsolutePath, entry.name)
      })
      return
    }
    try {
      getEditorFileOperationContext(useAppStore.getState(), listing.ownerFile, worktreePath)
    } catch (error) {
      setLoadState({
        status: 'error',
        message: extractIpcErrorMessage(
          error,
          t(
            'auto.components.editor.EditorPanelHeaderPath.7e2c1a9b04',
            'Could not list this folder.'
          )
        )
      })
      return
    }
    openEditorHeaderPathFile({
      currentFile: { ...listing.ownerFile, mode: activeFile.mode },
      ...joinEditorHeaderPathEntry(
        listing.directoryAbsolutePath,
        listing.directoryRelativePath,
        entry.name
      ),
      targetGroupId: activeGroupId ?? undefined,
      openFile,
      openMarkdownPreview
    })
    setListing(null)
  }

  return (
    <div className="editor-header-path editor-header-path--breadcrumbs" title={pathTitle}>
      {segments.map((segment, index) => (
        <Fragment key={segment.id}>
          {index > 0 ? <span className="editor-header-path-separator">/</span> : null}
          <Popover
            open={listing?.segmentId === segment.id}
            onOpenChange={(open) => {
              if (open) {
                openListing(segment)
                return
              }
              if (!open && listing?.segmentId === segment.id) {
                setListing(null)
              }
            }}
            modal={false}
          >
            <PopoverTrigger asChild>
              <button
                type="button"
                data-editor-header-path-segment={segment.id}
                className={
                  segment.isFile
                    ? 'editor-header-path-segment editor-header-path-segment-current'
                    : 'editor-header-path-segment'
                }
                aria-label={t(
                  'auto.components.editor.EditorPanelHeaderPath.5d0a8b17c3',
                  'Browse {{value0}}',
                  { value0: segment.label }
                )}
              >
                {segment.label}
              </button>
            </PopoverTrigger>
            {listing?.segmentId === segment.id ? (
              <PopoverContent
                align="start"
                side="bottom"
                sideOffset={4}
                tone="menu"
                wheelScroll
                className="w-auto"
              >
                <EditorHeaderPathDirectoryMenu
                  loadState={loadState}
                  directoryAbsolutePath={listing.directoryAbsolutePath}
                  currentFilePath={activeFile.filePath}
                  onSelectEntry={handleSelectEntry}
                />
              </PopoverContent>
            ) : null}
          </Popover>
        </Fragment>
      ))}
      {previewSuffix ? (
        <span className="editor-header-path-preview-suffix">{previewSuffix}</span>
      ) : null}
    </div>
  )
}
