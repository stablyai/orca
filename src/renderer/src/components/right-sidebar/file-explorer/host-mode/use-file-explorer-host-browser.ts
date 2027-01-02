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
import {
  hostBrowsePathKey,
  joinHostBrowsePath,
  parentHostBrowsePath
} from '#shared/file-access/host-browse-paths'
import {
  fetchHostDirectoryListing,
  hostFileToOpen,
  resolveHostEntry,
  type HostBrowseSource
} from './file-explorer-host-mode'

// A listing that lands at once shows no spinner, and a shown one does not flicker off.
const HOST_LOADING_SHOW_DELAY_MS = 200
const HOST_LOADING_LINGER_MS = 400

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
  activateEntry: (entry: DirEntry) => void
}

type HostBrowserSession = {
  key: string
  listing: HostDirectoryListing | null
  error: string | null
  pendingPath: string | null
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
  worktreePath
}: {
  visitKey: string | null
  source: HostBrowseSource | null
  worktreeId: string | null
  worktreePath: string | null
}): FileExplorerHostBrowser {
  const [session, setSession] = useState<HostBrowserSession | null>(null)
  const current = session && session.key === sessionKey ? session : null
  // Clicks race over the network: only the latest listing or file open may land.
  const listingGenerationRef = useRef(0)
  const activationGenerationRef = useRef(0)
  // Folders entered from a row that was no link; what a server holds below any other may lie outside.
  const plainFoldersRef = useRef(new Set<string>())
  // Counts the user's own clicks: opening a file may itself end the visit, which must not drop it.
  const clickRef = useRef(0)
  const sourceRef = useRef(source)
  const sessionRef = useRef(session)
  useLayoutEffect(() => {
    sourceRef.current = source
    sessionRef.current = session
  })

  const dropPendingAnswers = useCallback(() => {
    listingGenerationRef.current++
    activationGenerationRef.current++
  }, [])

  const startListing = useCallback(
    (key: string, dirPath: string) => {
      dropPendingAnswers()
      const generation = listingGenerationRef.current
      const source = sourceRef.current
      if (!source) {
        return
      }
      void fetchHostDirectoryListing(source, dirPath).then(
        (next) => {
          if (generation === listingGenerationRef.current) {
            setSession({ key, listing: next, error: null, pendingPath: null })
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
              translate(
                'fileExplorer.host.folderOpenFailed',
                'Could not open this folder: {{error}}',
                {
                  error: message
                }
              )
            )
            return
          }
          setSession({ key, listing: null, error: message, pendingPath: null })
        }
      )
    },
    [dropPendingAnswers]
  )

  useEffect(() => {
    plainFoldersRef.current = new Set()
    if (sessionKey && worktreePath) {
      startListing(sessionKey, worktreePath)
    }
    // A late answer must not open a file or show an error after the Explorer closed.
    return dropPendingAnswers
  }, [dropPendingAnswers, sessionKey, startListing, worktreePath])

  const navigate = useCallback(
    (dirPath: string) => {
      if (!sessionKey) {
        return
      }
      clickRef.current++
      setSession((prev) =>
        prev?.key === sessionKey
          ? { ...prev, pendingPath: dirPath }
          : { key: sessionKey, listing: null, error: null, pendingPath: dirPath }
      )
      startListing(sessionKey, dirPath)
    },
    [sessionKey, startListing]
  )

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
  const hasParent = currentPath !== null && parent !== currentPath
  const canNavigateUp = !loading && hasParent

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
      setSession((prev) => (prev?.pendingPath ? { ...prev, pendingPath: null } : prev))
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
      activateEntry
    ]
  )
}
