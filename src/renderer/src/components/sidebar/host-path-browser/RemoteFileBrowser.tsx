import { joinHostBrowsePath, parentHostBrowsePath } from '#shared/file-access/host-browse-paths'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import type React from 'react'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { FolderPlus, LoaderCircle, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { filterEntries, isPathMode, type DirEntry } from './remote-file-browser-entry-actions'
import { RemoteFileBrowserBreadcrumbs } from './RemoteFileBrowserBreadcrumbs'
import { RemoteFileBrowserEntryList } from './RemoteFileBrowserEntryList'
import { RemoteFileBrowserNewFolderRow } from './RemoteFileBrowserNewFolderRow'
import { initialRemoteFileBrowserHighlight } from './remote-file-browser-highlight'
import { useRemoteFileBrowserFilterKeyCommands } from './use-remote-file-browser-filter-key-commands'
import { useRemoteFileBrowserListing } from './use-remote-file-browser-listing'
import { fetchExistingBrowseListing } from './remote-file-browser-existing-path'
import { useRemoteFileBrowserPathPreview } from './use-remote-file-browser-path-preview'
import { useTranslate } from '@/i18n/use-translate'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'
import { runWithFinally } from '@/lib/run-with-finally'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

// Both IDs select an SSH host owned and listed by the paired server.
type RemoteFileBrowserProps = (
  | { targetId: string; runtimeEnvironmentId?: string }
  | { runtimeEnvironmentId: string; targetId?: never }
) & {
  initialPath?: string
  onSelect: (path: string) => void
  onCancel: () => void
}

const FILE_HINT_MS = 2000
const NO_ENTRIES: readonly DirEntry[] = []

export function RemoteFileBrowser({
  targetId,
  runtimeEnvironmentId,
  initialPath = '~',
  onSelect,
  onCancel
}: RemoteFileBrowserProps): React.JSX.Element {
  const t = useTranslate()
  const [resolvedPath, setResolvedPath] = useState('')
  const [entries, setEntries] = useState<DirEntry[]>([])
  const [pathFlavor, setPathFlavor] = useState<FilesystemPathFlavor>('posix')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [fileHint, setFileHint] = useState(false)
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  // A new object per attempt to create a folder, which can finish after the user moved on.
  const [createdIn, setCreatedIn] = useState<{ parentPath: string } | null>(null)
  // By name, so it survives reading the same folder again; another folder or any typing drops it.
  const [highlight, setHighlight] = useState<{
    folder: string
    filter: string
    name: string | undefined
  } | null>(null)
  const listboxId = useId()
  const genRef = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const fileHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const { fetchListing, homePathRef, forgetListings } = useRemoteFileBrowserListing(
    targetId,
    runtimeEnvironmentId
  )

  const clearFileHint = useCallback(() => {
    if (fileHintTimerRef.current) {
      clearTimeout(fileHintTimerRef.current)
      fileHintTimerRef.current = null
    }
    setFileHint(false)
  }, [])

  const {
    preview,
    handleInputChange,
    handleInputPaste,
    discardPreview,
    resetPreviewForNavigation,
    cancelPreviewWork,
    previewMatchesInput,
    refreshPreview
  } = useRemoteFileBrowserPathPreview({
    resolvedPath,
    pathFlavor,
    fetchListing,
    homePathRef,
    inputRef,
    clearFileHint,
    setFilter
  })

  const invalidateBrowseRequests = useCallback(() => {
    genRef.current++
  }, [])

  const setBrowserRootRef = useCallback(
    (node: HTMLDivElement | null): void => {
      if (node !== null) {
        return
      }
      // Cancel owner-scoped browse generations/timers when this picker detaches.
      invalidateBrowseRequests()
      cancelPreviewWork()
      for (const timerRef of [fileHintTimerRef, clickTimerRef]) {
        if (timerRef.current) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
      }
    },
    [invalidateBrowseRequests, cancelPreviewWork]
  )

  const loadDir = useCallback(
    async (dirPath: string, openExistingParent = false) => {
      const gen = ++genRef.current
      setLoading(true)
      setError(null)
      await runWithFinally(
        async () => {
          try {
            const { listing: result, listedPath } = openExistingParent
              ? await fetchExistingBrowseListing(dirPath, fetchListing)
              : { listing: await fetchListing(dirPath), listedPath: dirPath }
            if (gen !== genRef.current) {
              return
            }
            setResolvedPath(result.resolvedPath)
            setEntries(result.entries)
            setPathFlavor(result.pathFlavor)
            // Only bare ~ resolves the home anchor; ~/sub must not replace it.
            if (listedPath === '~') {
              homePathRef.current = result.resolvedPath
            }
          } catch (err) {
            if (gen !== genRef.current) {
              return
            }
            setError(readIpcErrorDetail(err) ?? String(err))
            setEntries([])
          }
        },
        () => {
          if (gen === genRef.current) {
            setLoading(false)
          }
        }
      )
    },
    [fetchListing, homePathRef]
  )

  // Invalidate preview generations on navigation so stale reads cannot overwrite committed state.
  const navigate = useCallback(
    (dirPath: string) => {
      setFilter('')
      resetPreviewForNavigation()
      clearFileHint()
      setNewFolderOpen(false)
      loadDir(dirPath)
    },
    [loadDir, clearFileHint, resetPreviewForNavigation]
  )

  const refreshAfterCreate = useEffectEvent(async (parentPath: string) => {
    refreshPreview()
    // A folder still loading is read afresh anyway, and its entries must not be replaced by these.
    if (loading || error !== null || resolvedPath !== parentPath) {
      return
    }
    const gen = genRef.current
    // Best effort: the list on screen still stands when this read fails.
    const listing = await fetchListing(parentPath).catch(() => null)
    if (listing && gen === genRef.current) {
      setEntries(listing.entries)
    }
  })
  // Not a passive effect: a click could navigate before that ran, while this still saw the old folder.
  useLayoutEffect(() => {
    if (createdIn) {
      void refreshAfterCreate(createdIn.parentPath)
    }
  }, [createdIn])

  useEffect(() => {
    // A suggested folder may not exist on the host yet.
    loadDir(initialPath, true)
  }, [loadDir, initialPath])

  const navigateInto = useCallback(
    (name: string) => {
      navigate(joinHostBrowsePath(resolvedPath, name, pathFlavor))
    },
    [resolvedPath, navigate, pathFlavor]
  )

  const navigateUp = useCallback(() => {
    if (resolvedPath === '/') {
      return
    }
    navigate(parentHostBrowsePath(resolvedPath, pathFlavor))
  }, [resolvedPath, navigate, pathFlavor])

  const filteredEntries = useMemo(() => filterEntries(entries, filter), [entries, filter])
  const previewFilteredEntries = useMemo(
    () => (preview ? filterEntries(preview.entries, preview.filter) : null),
    [preview]
  )
  // Why: while a listing loads only the spinner renders, so the prior rows can't be targeted.
  const displayEntries = loading ? NO_ENTRIES : (previewFilteredEntries ?? filteredEntries)
  // Preview rows resolve against their preview path rather than the committed directory.
  const listParentPath = preview?.resolvedPath ?? resolvedPath
  const highlightedIndex =
    highlight?.folder === listParentPath && highlight.filter === filter
      ? displayEntries.findIndex((entry) => entry.name === highlight.name)
      : -1
  // Why: a resolving preview keeps its prior rows on screen, but they are no longer targetable.
  const activeIndex = preview?.loading
    ? -1
    : highlightedIndex >= 0
      ? highlightedIndex
      : newFolderOpen
        ? -1 // The new-folder row starts with the focus.
        : initialRemoteFileBrowserHighlight(
            displayEntries,
            preview !== null && preview.filter === ''
          )
  const moveHighlight = useCallback(
    (index: number) =>
      setHighlight({ folder: listParentPath, filter, name: displayEntries[index]?.name }),
    [displayEntries, listParentPath, filter]
  )

  const triggerFileHint = useCallback(() => {
    if (fileHintTimerRef.current) {
      clearTimeout(fileHintTimerRef.current)
    }
    setFileHint(true)
    fileHintTimerRef.current = setTimeout(() => {
      setFileHint(false)
      fileHintTimerRef.current = null
    }, FILE_HINT_MS)
  }, [])

  const handleSelect = useCallback(() => {
    onSelect(resolvedPath)
  }, [resolvedPath, onSelect])

  const handleRowClick = useCallback(
    (entry: DirEntry) => {
      // Old rows can remain during preview resolution; ignore clicks until their parent path is known.
      if (preview?.loading) {
        return
      }
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current)
      }
      clickTimerRef.current = setTimeout(() => {
        clickTimerRef.current = null
        if (entry.isDirectory) {
          navigate(joinHostBrowsePath(listParentPath, entry.name, pathFlavor))
        } else {
          triggerFileHint()
        }
      }, 220)
    },
    [navigate, triggerFileHint, listParentPath, preview?.loading, pathFlavor]
  )

  const handleRowDoubleClick = useCallback(
    (entry: DirEntry) => {
      if (!entry.isDirectory || preview?.loading) {
        return
      }
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current)
        clickTimerRef.current = null
      }
      onSelect(joinHostBrowsePath(listParentPath, entry.name, pathFlavor))
    },
    [listParentPath, onSelect, preview?.loading, pathFlavor]
  )

  const handleFilterKeyDown = useRemoteFileBrowserFilterKeyCommands({
    loading,
    filter,
    setFilter,
    filteredEntries,
    displayEntries,
    activeIndex,
    moveHighlight,
    listParentPath,
    preview,
    previewMatchesInput,
    discardPreview,
    resolvedPath,
    pathFlavor,
    fetchListing,
    navigate,
    navigateInto,
    navigateUp,
    triggerFileHint,
    clearFileHint,
    onCancel
  })

  const isPreviewActive = preview !== null
  const showPreviewLoading = isPreviewActive && preview!.loading

  // Disable Select while previewing another path so visible and selected directories cannot disagree.
  const selectDisabled = loading || !resolvedPath || (isPreviewActive && filter !== '')
  // A typed path can show another folder than the one a new folder would go in.
  const newFolderDisabled =
    selectDisabled ||
    error !== null ||
    newFolderOpen ||
    isPreviewActive ||
    isPathMode(filter, pathFlavor)

  return (
    <div ref={setBrowserRootRef} className="flex flex-col gap-2 min-w-0 w-full">
      <RemoteFileBrowserBreadcrumbs
        resolvedPath={resolvedPath}
        pathFlavor={pathFlavor}
        loading={loading}
        navigate={navigate}
        navigateUp={navigateUp}
      />

      <div className="relative">
        <Search className="size-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
        <ImeInput
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded
          aria-autocomplete="list"
          aria-label={t('auto.components.sidebar.RemoteFileBrowser.inputLabel', 'Filter or path')}
          autoFocus
          value={filter}
          onChange={(e) => {
            setNewFolderOpen(false)
            setHighlight(null)
            handleInputChange(e.target.value)
          }}
          onPaste={handleInputPaste}
          onKeyDown={handleFilterKeyDown}
          placeholder={t(
            'auto.components.sidebar.RemoteFileBrowser.2300612806',
            'Type to filter or enter a path…'
          )}
          aria-controls={listboxId}
          aria-activedescendant={activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined}
          aria-invalid={!!preview?.error}
          aria-describedby={preview?.error ? 'remote-file-browser-path-error' : undefined}
          className={cn(
            'w-full h-7 pl-7 pr-7 text-xs rounded-md bg-background',
            'border border-border focus:outline-none focus:ring-1 focus:ring-ring',
            preview?.error && 'border-destructive/60 focus:ring-destructive/60'
          )}
        />
        {showPreviewLoading && (
          <LoaderCircle className="size-3.5 absolute right-2 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>

      {preview?.error && (
        <p
          id="remote-file-browser-path-error"
          role="alert"
          className="text-[11px] text-destructive px-0.5 -mt-1 [overflow-wrap:anywhere]"
        >
          {preview.error}
        </p>
      )}

      <RemoteFileBrowserEntryList
        loading={loading}
        error={error}
        entries={entries}
        displayEntries={displayEntries}
        activeIndex={activeIndex}
        listboxId={listboxId}
        filter={filter}
        preview={preview}
        isPreviewActive={isPreviewActive}
        inputRef={inputRef}
        handleRowClick={handleRowClick}
        handleRowDoubleClick={handleRowDoubleClick}
        topRow={
          newFolderOpen &&
          runtimeEnvironmentId && (
            <RemoteFileBrowserNewFolderRow
              environmentId={runtimeEnvironmentId}
              parentPath={resolvedPath}
              genRef={genRef}
              navigate={navigate}
              onSettled={() => {
                forgetListings()
                setCreatedIn({ parentPath: resolvedPath })
              }}
              onClose={() => {
                setNewFolderOpen(false)
                inputRef.current?.focus()
              }}
            />
          )
        }
      />

      <p
        className="block text-[10px] text-muted-foreground truncate w-full"
        title={fileHint ? undefined : resolvedPath}
      >
        {fileHint
          ? t(
              'auto.components.sidebar.RemoteFileBrowser.fileHint',
              "Files can't be opened as a project"
            )
          : t(
              'auto.components.sidebar.RemoteFileBrowser.971d85cc84',
              'Opens as a project on this host · {{value0}}',
              { value0: resolvedPath }
            )}
      </p>
      <div className="flex items-center justify-end gap-2">
        {/* An SSH host without its own Orca server can't take projects, so it gets no new folders. */}
        {runtimeEnvironmentId && !targetId && (
          <Button
            variant="outline"
            size="toolbar"
            className="mr-auto"
            onClick={() => setNewFolderOpen(true)}
            disabled={newFolderDisabled}
          >
            <FolderPlus className="size-3.5" />
            {t('auto.components.sidebar.RemoteFileBrowser.newFolder', 'New folder')}
          </Button>
        )}
        <Button variant="outline" size="sm" className="h-7 text-xs" onClick={onCancel}>
          {t('auto.components.sidebar.RemoteFileBrowser.f8b1deb1a4', 'Cancel')}
        </Button>
        <Button
          size="sm"
          className="h-7 text-xs"
          onClick={handleSelect}
          disabled={selectDisabled}
          title={resolvedPath}
        >
          {t('auto.components.sidebar.RemoteFileBrowser.9e060f5815', 'Select folder')}
        </Button>
      </div>
    </div>
  )
}
