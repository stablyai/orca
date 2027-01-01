import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useNativeChatDelayedFlag } from '@/components/native-chat/viewport/use-native-chat-delayed-flag'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isMissingRuntimePathError } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { useAppStore } from '@/store'
import { HostFileRefusal } from '@/lib/files/open/host-file-refusal'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { HostDirectoryListing } from '#shared/file-listing/host-directory-browse'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { joinHostBrowsePath, parentHostBrowsePath } from '#shared/file-access/host-browse-paths'
import {
  fetchHostDirectoryListing,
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
  /** The filter last asked of this folder, answered or not, so a failed one is not retried forever. */
  askedFor: HostBrowseFilter
  error: string | null
  pendingPath: string | null
}

function settledSession(
  key: string,
  listing: HostDirectoryListing | null,
  filter: HostBrowseFilter,
  error: string | null = null
): HostBrowserSession {
  return { key, listing, listedFor: filter, askedFor: filter, error, pendingPath: null }
}

const isSameFilter = (a: HostBrowseFilter, b: HostBrowseFilter): boolean =>
  a.query === b.query && a.showDotfiles === b.showDotfiles

/** True when the folder on screen is listed in part, so only its host can apply `filter`. */
function needsHostFilter(session: HostBrowserSession, filter: HostBrowseFilter): boolean {
  const { listing, listedFor, askedFor, pendingPath } = session
  if (
    listing?.hasMore === undefined ||
    (pendingPath !== null && pendingPath !== listing.resolvedPath) ||
    isSameFilter(askedFor, filter)
  ) {
    return false
  }
  // A complete answer to a broader filter holds every entry of a narrower one.
  return (
    pendingPath !== null ||
    listing.hasMore ||
    !filter.query.includes(listedFor.query) ||
    (filter.showDotfiles && !listedFor.showDotfiles)
  )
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
  const linkedFoldersRef = useRef(new Set<string>())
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
      const source = sourceRef.current
      if (!source) {
        return
      }
      void fetchHostDirectoryListing(source, dirPath, filter, previous).then(
        (next) => {
          if (generation === listingGenerationRef.current) {
            setSession(settledSession(key, next, filter))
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
          setSession(settledSession(key, null, filter, message))
        }
      )
    },
    []
  )

  useEffect(() => {
    linkedFoldersRef.current = new Set()
    if (sessionKey && worktreePath) {
      startListing(sessionKey, worktreePath, filterRef.current)
    }
    // A late answer must not open a file or show an error after the Explorer closed.
    return dropPendingAnswers
  }, [dropPendingAnswers, sessionKey, startListing, worktreePath])

  // Lists the folder on screen again, or its next page after `previous`.
  const relist = useCallback(
    (shown: HostBrowserSession, filter: HostBrowseFilter, previous?: HostDirectoryListing) => {
      if (shown.listing) {
        const { resolvedPath } = shown.listing
        setSession({ ...shown, askedFor: filter, pendingPath: resolvedPath })
        startListing(shown.key, resolvedPath, filter, previous)
      }
    },
    [startListing]
  )

  const navigate = useCallback(
    (dirPath: string) => {
      if (!sessionKey) {
        return
      }
      dropPendingAnswers()
      // The typed filter belongs to the folder being left.
      const filter = { ...filterRef.current, query: '' }
      const shown =
        sessionRef.current?.key === sessionKey
          ? sessionRef.current
          : settledSession(sessionKey, null, filter)
      if (shown.listing?.resolvedPath === dirPath) {
        relist(shown, filterRef.current)
        return
      }
      setSession({ ...shown, askedFor: shown.listedFor, pendingPath: dirPath })
      startListing(sessionKey, dirPath, filter)
    },
    [dropPendingAnswers, relist, sessionKey, startListing]
  )

  const loadMore = useCallback(() => {
    if (current?.listing?.hasMore && current.pendingPath === null) {
      relist(current, current.listedFor, current.listing)
    }
  }, [current, relist])

  useEffect(() => {
    if (!current || !needsHostFilter(current, filter)) {
      return
    }
    const timer = setTimeout(() => relist(current, filter), HOST_FILTER_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [current, filter, relist])

  const listing = current?.listing ?? null
  const loading = sessionKey !== null && (current === null || current.pendingPath !== null)
  const showLoading = useNativeChatDelayedFlag(loading, HOST_LOADING_SHOW_DELAY_MS, {
    lingerMs: HOST_LOADING_LINGER_MS,
    key: sessionKey ?? ''
  })
  const currentPath = listing?.resolvedPath ?? null
  const parent = currentPath
    ? parentHostBrowsePath(currentPath, listing?.pathFlavor ?? 'posix')
    : null
  // Loading more of this folder keeps its Parent row; only leaving the folder hides it.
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
      const openFolder = (): void => {
        if (entry.isSymlink) {
          linkedFoldersRef.current.add(entryPath)
        }
        navigate(entryPath)
      }
      if (entry.isDirectory) {
        openFolder()
        return
      }
      dropPendingAnswers()
      setSession((prev) =>
        prev?.pendingPath ? { ...prev, askedFor: prev.listedFor, pendingPath: null } : prev
      )
      const generation = activationGenerationRef.current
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
          const throughLink =
            entry.isSymlink ||
            [...linkedFoldersRef.current].some(
              (folder) => relativePathInsideRoot(folder, entryPath) !== null
            )
          const file = hostFileToOpen(
            source,
            workspace,
            { path: entryPath, throughLink },
            resolution
          )
          useAppStore.getState().openFile(file, {
            preview: true,
            focusEditor: true,
            ...(file.hostBrowse ? { forceContentReload: true } : {}),
            // Only a local open may skip the runtime; a runtime open must keep its owner.
            suppressActiveRuntimeFallback: source.kind === 'local'
          })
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
