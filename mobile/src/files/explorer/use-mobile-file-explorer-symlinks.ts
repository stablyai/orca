import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { hostReadClient } from '../../query/host-read-client'
import { triggerSelection } from '../../platform/haptics/haptics'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { canPreviewMobileFileRow } from '../preview/mobile-file-preview-navigation'
import type { TreeNode } from './file-tree'
import { isPathOrDescendant } from './mobile-file-explorer-mutations'
import { resolveSymlinkTargetKind } from './mobile-file-explorer-operations'

const NO_SYMLINK_DIRS: ReadonlySet<string> = new Set()

type OpenSymlinkHandlers = {
  filtering: boolean
  onToggleDirectory: (relativePath: string) => void
  previewFile: (relativePath: string, displayName: string) => void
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
    (node: TreeNode, handlersRef: { current: OpenSymlinkHandlers }) => {
      const previewable = canPreviewMobileFileRow({
        kind: node.kind === 'directory' ? 'text' : node.kind,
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
            triggerSelection()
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

  return { openedSymlinkDirs, openSymlink, cancelPendingSymlink, onSymlinkPathMoved }
}
