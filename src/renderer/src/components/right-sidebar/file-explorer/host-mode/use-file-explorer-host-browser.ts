import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isRemoteFileBrowserFilterQueryTooLarge } from '@/components/sidebar/host-path-browser/remote-file-browser-entry-actions'
import { useNativeChatDelayedFlag } from '@/components/native-chat/viewport/use-native-chat-delayed-flag'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { useAppStore } from '@/store'
import { HostFileRefusal } from '@/lib/files/open/host-file-refusal'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { HostDirectoryListing } from '#shared/file-listing/host-directory-browse'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import {
  hostBrowsePathKey,
  joinHostBrowsePath,
  parentHostBrowsePath
} from '#shared/file-access/host-browse-paths'
import {
  fetchHostDirectoryListing,
  HOST_BROWSE_PAGE_SIZE,
  hostFileToOpen,
  resolveHostEntry,
  type HostBrowseFilter,
  type HostBrowseSource
} from './file-explorer-host-mode'

// A listing that lands at once shows no spinner, and a shown one does not flicker off.
const HOST_LOADING_SHOW_DELAY_MS = 200
const HOST_LOADING_LINGER_MS = 400
const HOST_FILTER_DEBOUNCE_MS = 300

export type FileExplorerHostBrowser = {
  listing: HostDirectoryListing | null
  loading: boolean
  /** `loading` without flicker, for visible spinners. */
  showLoading: boolean
  error: string | null
  hasParent: boolean
  canNavigateUp: boolean
  navigate: (dirPath: string) => void
  navigateUp: () => void
  refresh: () => void
  /** The host may hold more entries that match the filter. */
  incomplete: boolean
  /** Whether `listing` can answer the current filter, so its counts are about it. */
  answered: boolean
  /** Appends the next page, or asks again for a filter the host has not answered. */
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

/** False when entries matching `filter` may be missing from `listing`, a server's answer to `listedFor`. */
function answersFilter(
  listing: HostDirectoryListing,
  listedFor: HostBrowseFilter,
  filter: HostBrowseFilter
): boolean {
  if (
    listing.hasMore === undefined ||
    (listedFor.query === filter.query && listedFor.showDotfiles === filter.showDotfiles)
  ) {
    return true
  }
  // Only a whole unfiltered folder is filtered here: Unicode folding can make a longer query match more.
  return (
    !listing.hasMore && listedFor.query === '' && (listedFor.showDotfiles || !filter.showDotfiles)
  )
}

/** Whether the reply to `requestedFor` will answer `filter`; only a listing of one page tells it will be whole. */
function willAnswerFilter(
  listing: HostDirectoryListing,
  listedFor: HostBrowseFilter,
  requestedFor: HostBrowseFilter,
  filter: HostBrowseFilter
): boolean {
  const onePage = listing.hasMore !== false || listing.entries.length <= HOST_BROWSE_PAGE_SIZE
  const staysWhole = onePage && answersFilter(listing, listedFor, requestedFor)
  return answersFilter(staysWhole ? listing : { ...listing, hasMore: true }, requestedFor, filter)
}

/** Whether every folder from the workspace root down to the listed one is known to be no link. */
function isPlainWorkspaceFolder(
  worktreePath: string,
  { resolvedPath, pathFlavor }: HostDirectoryListing,
  plainFolders: ReadonlySet<string>
): boolean {
  let folder = resolvedPath
  while (
    plainFolders.has(hostBrowsePathKey(folder, pathFlavor)) &&
    relativePathInsideRoot(worktreePath, folder)
  ) {
    folder = parentHostBrowsePath(folder, pathFlavor)
  }
  return relativePathInsideRoot(worktreePath, folder) === ''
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
  // Clicks race over the network: only the latest listing or file open may land.
  const listingGenerationRef = useRef(0)
  const activationGenerationRef = useRef(0)
  // The filter the latest listing request was sent for; null once a newer filter dropped it.
  const requestedForRef = useRef<HostBrowseFilter | null>(null)
  // Folders entered from a row that was no link; what a server holds below any other may lie outside.
  const plainFoldersRef = useRef(new Set<string>())
  // Counts the user's own clicks: opening a file may itself end the visit, which must not drop it.
  const clickRef = useRef(0)
  const sourceRef = useRef(source)
  const sessionRef = useRef(session)
  const filterRef = useRef(filter)
  useLayoutEffect(() => {
    sourceRef.current = source
    sessionRef.current = session
    filterRef.current = filter
  })

  const dropPendingAnswers = useCallback(() => {
    listingGenerationRef.current++
    activationGenerationRef.current++
  }, [])

  const startListing = useCallback(
    (key: string, dirPath: string, filter: HostBrowseFilter, previous?: HostDirectoryListing) => {
      const generation = ++listingGenerationRef.current
      requestedForRef.current = filter
      const source = sourceRef.current
      if (!source) {
        return
      }
      void fetchHostDirectoryListing(source, dirPath, filter, previous).then(
        (next) => {
          if (generation === listingGenerationRef.current) {
            setSession({ key, listing: next, listedFor: filter, error: null, pendingPath: null })
          }
        },
        (err: unknown) => {
          if (generation !== listingGenerationRef.current) {
            return
          }
          const message = extractIpcErrorMessage(err, 'Unknown error')
          const previous = sessionRef.current
          if (previous?.key === key && previous.listing) {
            // An unopenable folder leaves you where you were.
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
          setSession({ key, listing: null, listedFor: filter, error: message, pendingPath: null })
        }
      )
    },
    []
  )

  useEffect(() => {
    plainFoldersRef.current = new Set()
    if (sessionKey && worktreePath) {
      startListing(sessionKey, worktreePath, filterRef.current)
    }
    // A late answer must not open a file or show an error after the Explorer closed.
    return dropPendingAnswers
  }, [dropPendingAnswers, sessionKey, startListing, worktreePath])

  // Lists the folder on screen again, or its next page after `previous`.
  const relist = useCallback(
    (filter: HostBrowseFilter, previous?: HostDirectoryListing) => {
      const shown = sessionRef.current
      if (shown?.listing && shown.key === sessionKey) {
        const { resolvedPath } = shown.listing
        setSession({ ...shown, pendingPath: resolvedPath })
        startListing(shown.key, resolvedPath, filter, previous)
      }
    },
    [sessionKey, startListing]
  )

  const navigate = useCallback(
    (dirPath: string) => {
      if (!sessionKey) {
        return
      }
      dropPendingAnswers()
      clickRef.current++
      const shown = sessionRef.current?.key === sessionKey ? sessionRef.current : null
      if (shown?.listing?.resolvedPath === dirPath) {
        const { listing, listedFor } = shown
        const filter = filterRef.current
        // Asking as before keeps a whole folder whole, whatever is typed by the time it arrives.
        relist(willAnswerFilter(listing, listedFor, listedFor, filter) ? listedFor : filter)
        return
      }
      // The typed filter belongs to the folder being left.
      const filter = { ...filterRef.current, query: '' }
      setSession({
        ...(shown ?? { key: sessionKey, listing: null, listedFor: filter, error: null }),
        pendingPath: dirPath
      })
      startListing(sessionKey, dirPath, filter)
    },
    [dropPendingAnswers, relist, sessionKey, startListing]
  )

  const listing = current?.listing ?? null
  const listedFor = current?.listedFor ?? filter
  const tooLarge = isRemoteFileBrowserFilterQueryTooLarge(filter.query)
  const answered = tooLarge || !listing || answersFilter(listing, listedFor, filter)
  const incomplete = !tooLarge && (listing?.hasMore === true || !answered)
  const pendingPath = current?.pendingPath ?? null
  const leaving = pendingPath !== null && pendingPath !== listing?.resolvedPath

  // Runs again only for a new filter, a new listing or a folder that failed to open, so a failed
  // request is not repeated on its own.
  useEffect(() => {
    const requestedFor = requestedForRef.current
    if (
      leaving ||
      (answered &&
        (!listing || !requestedFor || willAnswerFilter(listing, listedFor, requestedFor, filter)))
    ) {
      return
    }
    // What is still loading was asked for with a filter that cannot answer this one.
    requestedForRef.current = null
    listingGenerationRef.current++
    setSession((prev) => (prev?.pendingPath ? { ...prev, pendingPath: null } : prev))
    if (answered) {
      return
    }
    const timer = setTimeout(() => {
      // Load more or Refresh may have asked for this filter already.
      if (!requestedForRef.current) {
        relist(filter)
      }
    }, HOST_FILTER_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [answered, filter, leaving, listedFor, listing, relist])

  const loadMore = useCallback(() => {
    if (listing && incomplete && pendingPath === null) {
      relist(filter, answered ? listing : undefined)
    }
  }, [answered, filter, incomplete, listing, pendingPath, relist])

  const loading = sessionKey !== null && (current === null || current.pendingPath !== null)
  const showLoading = useNativeChatDelayedFlag(loading, HOST_LOADING_SHOW_DELAY_MS, {
    lingerMs: HOST_LOADING_LINGER_MS,
    key: sessionKey ?? ''
  })
  const currentPath = listing?.resolvedPath ?? null
  const parent = currentPath
    ? parentHostBrowsePath(currentPath, listing?.pathFlavor ?? 'posix')
    : null
  const hasParent = currentPath !== null && parent !== currentPath
  const canNavigateUp = !leaving && hasParent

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
      const openFolder = (): void => {
        const key = hostBrowsePathKey(entryPath, listing.pathFlavor)
        if (entry.isSymlink) {
          plainFoldersRef.current.delete(key)
        } else {
          plainFoldersRef.current.add(key)
        }
        navigate(entryPath)
      }
      if (entry.isDirectory) {
        openFolder()
        return
      }
      dropPendingAnswers()
      setSession((prev) =>
        // A new listing object makes the effect above ask again for a filter this click dropped.
        prev?.pendingPath && prev.listing
          ? { ...prev, listing: { ...prev.listing }, pendingPath: null }
          : prev
      )
      const generation = activationGenerationRef.current
      const click = ++clickRef.current
      const workspace = { worktreeId, worktreePath }
      void resolveHostEntry(source, entryPath, entry, workspace).then(
        (resolution) => {
          if (generation !== activationGenerationRef.current) {
            return
          }
          if (resolution.kind === 'directory') {
            openFolder()
            return
          }
          if (resolution.kind === 'unsupported') {
            toast.error(
              translate('fileExplorer.host.unsupportedEntry', 'This item cannot be opened.')
            )
            return
          }
          const mayBeLinked =
            entry.isSymlink ||
            !isPlainWorkspaceFolder(worktreePath, listing, plainFoldersRef.current)
          const file = hostFileToOpen(source, workspace, mayBeLinked, resolution)
          void useAppStore.getState().openFile(
            file,
            {
              preview: true,
              focusEditor: true,
              ...(file.hostBrowse ? { forceContentReload: true } : {}),
              // Only a local open may skip the runtime; a runtime open must keep its owner.
              suppressActiveRuntimeFallback: source.kind === 'local'
            },
            () => click === clickRef.current
          )
        },
        (err: unknown) => {
          if (generation !== activationGenerationRef.current) {
            return
          }
          // Loss of contact with the host is not evidence the file is gone.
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
    [dropPendingAnswers, listing, navigate, source, worktreeId, worktreePath]
  )

  const error = current?.error ?? null
  return useMemo(
    () => ({
      listing,
      loading,
      showLoading,
      error,
      hasParent,
      canNavigateUp,
      navigate,
      navigateUp,
      refresh,
      incomplete,
      answered,
      loadMore,
      activateEntry
    }),
    [
      listing,
      loading,
      showLoading,
      error,
      hasParent,
      canNavigateUp,
      navigate,
      navigateUp,
      refresh,
      incomplete,
      answered,
      loadMore,
      activateEntry
    ]
  )
}
