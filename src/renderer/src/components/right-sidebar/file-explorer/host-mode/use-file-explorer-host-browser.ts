import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { HostFileRefusal } from '../../../terminal-pane/host-files/host-file-refusal'
import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import type { HostDirectoryListing } from '../../../../../../shared/file-listing/host-directory-browse'
import {
  joinHostBrowsePath,
  parentHostBrowsePath
} from '../../../../../../shared/file-access/host-browse-paths'
import {
  fetchHostDirectoryListing,
  filterForListing,
  hostFilterRefetchPath,
  planHostFileOpen,
  resolveHostEntry,
  type HostBrowseFilter,
  type HostBrowseSource
} from './file-explorer-host-mode'
import { openHostFile } from './file-explorer-host-open'

// Why: local listings land in a few ms; a spinner that short reads as a glitch (STYLEGUIDE UX rule 1).
const HOST_LOADING_SHOW_DELAY_MS = 200
// Why: once shown, a spinner that vanishes a few ms later flickers just the same.
const HOST_LOADING_MIN_VISIBLE_MS = 400
const HOST_FILTER_REFETCH_DEBOUNCE_MS = 300

export type FileExplorerHostBrowser = {
  listing: HostDirectoryListing | null
  loading: boolean
  /** `loading` once it has outlasted HOST_LOADING_SHOW_DELAY_MS, held for HOST_LOADING_MIN_VISIBLE_MS; drives visible spinners. */
  showLoading: boolean
  error: string | null
  canNavigateUp: boolean
  navigate: (dirPath: string) => void
  navigateUp: () => void
  refresh: () => void
  /** Appends the next page of a partial listing. */
  loadMore: () => void
  activateEntry: (entry: DirEntry) => void
}

type HostBrowserSession = {
  key: string
  listing: HostDirectoryListing | null
  /** The filter `listing` was fetched with. */
  listedFor: HostBrowseFilter
  error: string | null
  pendingPath: string | null
}

/** One browsing session per Host visit; `visitKey` is null outside Host mode. */
export function useFileExplorerHostBrowser({
  visitKey: sessionKey,
  source,
  worktreeId,
  worktreePath,
  filter
}: {
  visitKey: string | null
  source: HostBrowseSource | null
  worktreeId: string | null
  worktreePath: string | null
  filter: HostBrowseFilter
}): FileExplorerHostBrowser {
  const [session, setSession] = useState<HostBrowserSession | null>(null)
  const current = session && session.key === sessionKey ? session : null
  // Why: breadcrumb clicks race over SSH exec channels; only the latest request may land.
  const listingGenerationRef = useRef(0)
  const activationGenerationRef = useRef(0)
  // Why: source objects are rebuilt each render; requests only need the latest host.
  const sourceRef = useRef(source)
  const sessionRef = useRef(session)
  const filterRef = useRef(filter)
  useLayoutEffect(() => {
    sourceRef.current = source
    sessionRef.current = session
    filterRef.current = filter
  })

  const startListing = useCallback(
    (
      key: string,
      dirPath: string,
      generation: number,
      listedFor: HostBrowseFilter,
      more?: HostDirectoryListing
    ) => {
      const source = sourceRef.current
      if (!source) {
        return
      }
      void fetchHostDirectoryListing(source, dirPath, listedFor, more).then(
        (listing) => {
          if (generation === listingGenerationRef.current) {
            setSession({ key, listing, listedFor, error: null, pendingPath: null })
          }
        },
        (err: unknown) => {
          if (generation !== listingGenerationRef.current) {
            return
          }
          const message = extractIpcErrorMessage(err, 'Unknown error')
          const previous = sessionRef.current
          if (previous?.key === key && previous.listing) {
            // Why: like Finder/MobaXterm, an unopenable folder leaves you where you were.
            setSession({ ...previous, pendingPath: null })
            toast.error(
              previous.listing.resolvedPath === dirPath
                ? translate(
                    'fileExplorer.host.entriesLoadFailed',
                    'Could not load entries of this folder: {{error}}',
                    { error: message }
                  )
                : translate(
                    'fileExplorer.host.folderOpenFailed',
                    'Could not open this folder: {{error}}',
                    { error: message }
                  )
            )
            return
          }
          setSession({ key, listing: null, listedFor, error: message, pendingPath: null })
        }
      )
    },
    []
  )

  useEffect(() => {
    const generation = ++listingGenerationRef.current
    activationGenerationRef.current++
    if (sessionKey && worktreePath) {
      startListing(sessionKey, worktreePath, generation, filterRef.current)
    }
  }, [sessionKey, startListing, worktreePath])

  const filterTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Lists `dirPath` with the current filter; unlike navigate, leaves a pending click resolution alone.
  const relist = useCallback(
    (dirPath: string | null) => {
      if (!sessionKey || !dirPath) {
        return
      }
      const generation = ++listingGenerationRef.current
      const listedFor = filterForListing(dirPath, sessionRef.current, filterRef.current)
      setSession((prev) =>
        prev?.key === sessionKey
          ? { ...prev, pendingPath: dirPath }
          : { key: sessionKey, listing: null, listedFor, error: null, pendingPath: dirPath }
      )
      startListing(sessionKey, dirPath, generation, listedFor)
    },
    [sessionKey, startListing]
  )

  const navigate = useCallback(
    (dirPath: string) => {
      // Why: this listing carries the current filter; a due filter refetch would pull the user back.
      clearTimeout(filterTimerRef.current)
      // Why: a slow click resolution must not pull the user back after they navigated away.
      activationGenerationRef.current++
      relist(dirPath)
    },
    [relist]
  )

  const loadMore = useCallback(() => {
    const previous = sessionRef.current
    const listing = previous?.listing
    if (previous?.key !== sessionKey || !listing?.hasMore || previous.pendingPath !== null) {
      return
    }
    const generation = ++listingGenerationRef.current
    setSession({ ...previous, pendingPath: listing.resolvedPath })
    startListing(previous.key, listing.resolvedPath, generation, previous.listedFor, listing)
  }, [sessionKey, startListing])

  // Why: a partial listing cannot be filtered locally, so the host filters it once typing pauses.
  // The folder is read again when the timer fires, so it never relists a folder the user left.
  const { query, showDotfiles } = filter
  const settledListing = current?.listing
  useEffect(() => {
    const due = () => hostFilterRefetchPath(sessionRef.current, sessionKey, filterRef.current)
    if (!due()) {
      return
    }
    filterTimerRef.current = setTimeout(() => relist(due()), HOST_FILTER_REFETCH_DEBOUNCE_MS)
    return () => clearTimeout(filterTimerRef.current)
  }, [query, relist, sessionKey, settledListing, showDotfiles])

  const listing = current?.listing ?? null
  const loading = sessionKey !== null && (current === null || current.pendingPath !== null)
  const [shownLoadingKey, setShownLoadingKey] = useState<string | null>(null)
  const shownLoadingAtRef = useRef(0)
  useEffect(() => {
    if (sessionKey === null) {
      setShownLoadingKey(null)
      return
    }
    if (loading) {
      if (shownLoadingKey === sessionKey) {
        return
      }
      const timer = setTimeout(() => {
        shownLoadingAtRef.current = Date.now()
        setShownLoadingKey(sessionKey)
      }, HOST_LOADING_SHOW_DELAY_MS)
      return () => clearTimeout(timer)
    }
    if (shownLoadingKey === null) {
      return
    }
    if (shownLoadingKey !== sessionKey) {
      setShownLoadingKey(null)
      return
    }
    const remaining = HOST_LOADING_MIN_VISIBLE_MS - (Date.now() - shownLoadingAtRef.current)
    const timer = setTimeout(() => setShownLoadingKey(null), Math.max(0, remaining))
    return () => clearTimeout(timer)
  }, [loading, sessionKey, shownLoadingKey])
  const showLoading = sessionKey !== null && shownLoadingKey === sessionKey
  const currentPath = listing?.resolvedPath ?? null
  const parent = currentPath
    ? parentHostBrowsePath(currentPath, listing?.pathFlavor ?? 'posix')
    : null
  // Why: a page load or refetch of this folder keeps its Parent row; only leaving it hides the row.
  const canNavigateUp =
    currentPath !== null &&
    (current?.pendingPath ?? currentPath) === currentPath &&
    parent !== currentPath

  const navigateUp = useCallback(() => {
    if (canNavigateUp && parent) {
      navigate(parent)
    }
  }, [canNavigateUp, navigate, parent])

  const refresh = useCallback(() => {
    const target = currentPath ?? worktreePath
    if (target) {
      navigate(target)
    }
  }, [currentPath, navigate, worktreePath])

  const activateEntry = useCallback(
    (entry: DirEntry) => {
      if (!source || !listing || !worktreeId || !worktreePath) {
        return
      }
      const entryPath = joinHostBrowsePath(listing.resolvedPath, entry.name, listing.pathFlavor)
      const generation = ++activationGenerationRef.current
      void resolveHostEntry(source, entryPath, entry, { worktreeId, worktreePath }).then(
        (resolution) => {
          if (generation !== activationGenerationRef.current) {
            return
          }
          if (resolution.kind === 'directory') {
            navigate(entryPath)
            return
          }
          if (resolution.kind === 'unsupported') {
            toast.error(
              translate('fileExplorer.host.unsupportedEntry', 'This item cannot be opened.')
            )
            return
          }
          openHostFile({
            plan: planHostFileOpen({
              worktreePath,
              entryPath,
              workspaceRelativePath: resolution.workspaceRelativePath,
              realPath: resolution.realPath,
              grantId: resolution.grantId
            }),
            source,
            worktreeId
          })
        },
        (err: unknown) => {
          if (generation !== activationGenerationRef.current) {
            return
          }
          // Why: loss of contact with the host is not evidence the file is gone.
          toast.error(
            isMissingRuntimePathError(err)
              ? translate('fileExplorer.host.entryMissing', 'This item no longer exists.')
              : err instanceof HostFileRefusal
                ? err.message
                : translate(
                    'fileExplorer.host.entryUnverifiable',
                    'Could not reach this item: {{error}}',
                    { error: extractIpcErrorMessage(err, 'Unknown error') }
                  )
          )
        }
      )
    },
    [listing, navigate, source, worktreeId, worktreePath]
  )

  const error = current?.error ?? null
  return useMemo(
    () => ({
      listing,
      loading,
      showLoading,
      error,
      canNavigateUp,
      navigate,
      navigateUp,
      refresh,
      loadMore,
      activateEntry
    }),
    [
      listing,
      loading,
      showLoading,
      error,
      canNavigateUp,
      navigate,
      navigateUp,
      refresh,
      loadMore,
      activateEntry
    ]
  )
}
