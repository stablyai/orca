import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { hostReadClient } from '../../query/host-read-client'
import { triggerSelection } from '../../platform/haptics/haptics'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { canPreviewMobileFileRow } from '../preview/mobile-file-preview-navigation'
import {
  getMobileFileKind,
  joinRelativePath,
  type MobileDirEntry,
  type ToggleDirectory,
  type TreeNode
} from './file-tree'
import { isPathOrDescendant } from './mobile-file-explorer-mutations'
import { resolveSymlinkTargetKind } from './mobile-file-explorer-operations'

const NO_SYMLINK_DIRS: ReadonlySet<string> = new Set()

type OpenSymlinkHandlers = {
  filtering: boolean
  onToggleDirectory: ToggleDirectory
  previewFile: (relativePath: string, displayName: string) => void
}

// Without followSymlinks, re-reading a parent lists opened folder links as files (#61873).
export function withOpenedSymlinkDirectories(
  entries: MobileDirEntry[],
  parentPath: string,
  openedSymlinkDirs: ReadonlySet<string>
): MobileDirEntry[] {
  if (openedSymlinkDirs.size === 0) {
    return entries
  }
  let next: MobileDirEntry[] | null = null
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (
      !entry.isDirectory &&
      entry.isSymlink &&
      openedSymlinkDirs.has(joinRelativePath(parentPath, entry.name))
    ) {
      next ??= entries.slice()
      next[index] = { ...entry, isDirectory: true }
    }
  }
  return next ?? entries
}

function withSymlinkDirMoved(
  opened: ReadonlySet<string>,
  from: string,
  to: string | null
): Set<string> | null {
  if (![...opened].some((path) => isPathOrDescendant(path, from))) {
    return null
  }
  return new Set(
    [...opened].flatMap((path) =>
      !isPathOrDescendant(path, from) ? [path] : to === null ? [] : [to + path.slice(from.length)]
    )
  )
}

/** Resolves tapped symlink rows via `files.stat` so folder symlinks expand instead of failing file preview. */
export function useMobileFileExplorerSymlinks(args: {
  scope: string
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  setExpanded: Dispatch<SetStateAction<Set<string>>>
  refreshDirectory: (relativePath: string) => Promise<unknown>
}) {
  const { scope, client, connState, worktreeId, setExpanded, refreshDirectory } = args
  const [scopedOpened, setScopedOpened] = useState({ scope, paths: new Set<string>() })
  const openedSymlinkDirs = scopedOpened.scope === scope ? scopedOpened.paths : NO_SYMLINK_DIRS
  const liveScope = useRef<string | null>(scope)
  const tapSeqRef = useRef(0)
  useEffect(() => {
    liveScope.current = scope
    tapSeqRef.current += 1
    return () => {
      liveScope.current = null
      tapSeqRef.current += 1
    }
  }, [scope])
  const pendingRef = useRef(new Map<string, number>())
  const connStateRef = useRef(connState)
  useEffect(() => {
    connStateRef.current = connState
  }, [connState])

  const cancelPendingSymlink = useCallback(() => {
    tapSeqRef.current += 1
  }, [])

  const onSymlinkPathMoved = useCallback(
    (from: string, to: string | null) => {
      tapSeqRef.current += 1
      setScopedOpened((previous) => {
        if (previous.scope !== scope || previous.paths.size === 0) {
          return previous
        }
        const next = withSymlinkDirMoved(previous.paths, from, to)
        return next ? { scope, paths: next } : previous
      })
    },
    [scope]
  )

  const openSymlink = useCallback(
    (
      node: Pick<TreeNode, 'relativePath' | 'name' | 'kind'>,
      handlersRef: { current: OpenSymlinkHandlers },
      options: { haptic?: boolean } = {}
    ) => {
      const previewable = canPreviewMobileFileRow({
        kind: node.kind === 'directory' ? getMobileFileKind(node.relativePath) : node.kind,
        relativePath: node.relativePath
      })
      if (!client || connStateRef.current !== 'connected') {
        if (previewable) {
          handlersRef.current.previewFile(node.relativePath, node.name)
        }
        return
      }
      const opKey = `${scope}\0${node.relativePath}`
      if (pendingRef.current.get(opKey) === tapSeqRef.current) {
        return
      }
      const sentScope = scope
      const tapSeq = ++tapSeqRef.current
      pendingRef.current.set(opKey, tapSeq)
      void resolveSymlinkTargetKind(hostReadClient(client), worktreeId, node.relativePath)
        .then((kind) => {
          if (liveScope.current !== sentScope || tapSeqRef.current !== tapSeq) {
            return
          }
          if (kind === 'transport-error') {
            return
          }
          if (kind === 'directory') {
            if (options.haptic !== false) {
              triggerSelection()
            }
            setScopedOpened((previous) => {
              const current = previous.scope === sentScope ? previous.paths : new Set<string>()
              if (current.has(node.relativePath)) {
                return previous
              }
              const next = new Set(current)
              next.add(node.relativePath)
              return { scope: sentScope, paths: next }
            })
            if (handlersRef.current.filtering) {
              handlersRef.current.onToggleDirectory(node.relativePath)
            } else {
              setExpanded((previous) => {
                if (previous.has(node.relativePath)) {
                  return previous
                }
                const next = new Set(previous)
                next.add(node.relativePath)
                return next
              })
              void refreshDirectory(node.relativePath)
            }
            return
          }
          // Target is no longer a directory: drop any remembered override (and descendants) before previewing.
          setScopedOpened((previous) => {
            if (previous.scope !== sentScope || previous.paths.size === 0) {
              return previous
            }
            const next = withSymlinkDirMoved(previous.paths, node.relativePath, null)
            return next ? { scope: sentScope, paths: next } : previous
          })
          if (previewable) {
            handlersRef.current.previewFile(node.relativePath, node.name)
          }
        })
        .finally(() => {
          if (pendingRef.current.get(opKey) === tapSeq) {
            pendingRef.current.delete(opKey)
          }
        })
    },
    [client, refreshDirectory, scope, setExpanded, worktreeId]
  )

  const toggleDirectoryWithSymlinkRevalidation = useCallback(
    (
      relativePath: string,
      expanded: ReadonlySet<string>,
      handlersRef: { current: OpenSymlinkHandlers },
      folderChain?: readonly string[]
    ) => {
      // Only real folders can form a chain, even if a link used to occupy the same path.
      if (
        !folderChain &&
        client &&
        connStateRef.current === 'connected' &&
        !expanded.has(relativePath) &&
        openedSymlinkDirs.has(relativePath)
      ) {
        const name = relativePath.slice(relativePath.lastIndexOf('/') + 1)
        openSymlink({ relativePath, name, kind: getMobileFileKind(relativePath) }, handlersRef, {
          haptic: false
        })
        return
      }
      cancelPendingSymlink()
      handlersRef.current.onToggleDirectory(relativePath, folderChain)
    },
    [cancelPendingSymlink, client, openSymlink, openedSymlinkDirs]
  )

  return {
    openedSymlinkDirs,
    openSymlink,
    toggleDirectoryWithSymlinkRevalidation,
    cancelPendingSymlink,
    onSymlinkPathMoved
  }
}
