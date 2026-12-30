import { useCallback, useEffect, useRef } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  getWorktreeRowIdentity,
  isSameWorktreeRow
} from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { worktreePinWrite } from '../host-screen-operations'
import type { HostScreenState } from '../use-host-screen-state'
import { worktreeReadStateWrite, worktreeStatusWrite } from './workspace-row-menu-operations'

export type RowPatch = Partial<Pick<Worktree, 'isPinned' | 'unread' | 'workspaceStatus'>>

/** A list drawn elsewhere shows `patch` at once; `settled` is the host's answer, which its next list carries. */
export type OnRowPatched = (row: Worktree, patch: RowPatch, settled: boolean) => void

/** Optimistic row edits written at the row's owner. */
export function useHostWorktreeRowWrites(args: {
  clientForRow: (item: Worktree) => RpcClient | null
  hostId: string | undefined
  onRowPatched?: OnRowPatched
  state: Pick<
    HostScreenState,
    'setActionError' | 'setServerWorkspaces' | 'setWorktrees' | 'setLastKnownWorktrees'
  >
  updateLocalPins: (worktreeId: string, pinned: boolean) => void
}) {
  const { clientForRow, hostId, onRowPatched, state, updateLocalPins } = args
  const { setActionError, setServerWorkspaces, setWorktrees, setLastKnownWorktrees } = state
  // Writes to one row field run in order; only the latest one's refusal puts the row back, to the
  // value the host last took.
  const writesRef = useRef(
    new Map<string, { id: number; done: Promise<unknown>; committed: RowPatch }>()
  )
  // The sidebar is reused across computers; the last one's late answers must not edit this one's rows.
  useEffect(() => {
    writesRef.current = new Map()
  }, [hostId])

  const patchRow = useCallback(
    (item: Worktree, patch: RowPatch) => {
      const apply = (rows: readonly Worktree[]) =>
        rows.map((row) => (isSameWorktreeRow(row, item) ? { ...row, ...patch } : row))
      if (item.hostId?.startsWith('runtime:')) {
        setServerWorkspaces((prev) => ({ ...prev, worktrees: apply(prev.worktrees) }))
        return
      }
      setWorktrees(apply)
      setLastKnownWorktrees(apply)
      if (patch.isPinned !== undefined) {
        updateLocalPins(item.worktreeId, patch.isPinned)
      }
    },
    [setServerWorkspaces, setWorktrees, setLastKnownWorktrees, updateLocalPins]
  )

  const write = useCallback(
    (
      item: Worktree,
      patch: RowPatch,
      previous: RowPatch,
      send: (client: RpcClient) => Promise<boolean>,
      quiet = false
    ) => {
      const rowClient = clientForRow(item)
      if (!rowClient) {
        return
      }
      const key = `${getWorktreeRowIdentity(item)}:${Object.keys(patch).join()}`
      const writes = writesRef.current
      const before = writes.get(key)
      const id = (before?.id ?? 0) + 1
      patchRow(item, patch)
      onRowPatched?.(item, patch, false)
      const done = (before?.done ?? Promise.resolve())
        .then(() => send(rowClient))
        .catch(() => false)
        .then((accepted) => {
          const entry = writes.get(key)
          if (!entry || writes !== writesRef.current) {
            return
          }
          if (accepted) {
            entry.committed = patch
          }
          if (entry.id !== id) {
            return
          }
          if (!accepted) {
            patchRow(item, entry.committed)
            if (!quiet) {
              setActionError(
                translate('home.automationsTab.toggleFailed', 'Couldn’t update {{name}}', {
                  name: item.displayName || item.repo
                })
              )
            }
          }
          onRowPatched?.(item, entry.committed, true)
          // Settled with nothing queued behind it: the next write starts from the row as then listed.
          writes.delete(key)
        })
      writes.set(key, { id, done, committed: before?.committed ?? previous })
    },
    [clientForRow, onRowPatched, patchRow, setActionError]
  )

  const setWorktreeUnread = useCallback(
    /** `arrival`: opening the workspace reads its flag, as arriving on the desktop does, and leaves its agents' alerts alone. */
    (item: Worktree, unread: boolean, cause: 'mark' | 'arrival' = 'mark') =>
      write(
        item,
        { unread },
        { unread: item.unread },
        async (client) => {
          const reply = await worktreeReadStateWrite.request(client, {
            worktree: `id:${item.worktreeId}`,
            isUnread: unread,
            // As desktop's Mark Read: the agents' alerts are read too.
            ...(unread || cause === 'arrival' ? {} : { acknowledgeAttention: true })
          })
          return worktreeReadStateWrite.interpret(reply).accepted
        },
        cause === 'arrival'
      ),
    [write]
  )

  const setWorktreeStatus = useCallback(
    (item: Worktree, workspaceStatus: string) =>
      write(
        item,
        { workspaceStatus },
        { workspaceStatus: item.workspaceStatus },
        async (client) => {
          const reply = await worktreeStatusWrite.request(client, {
            worktree: `id:${item.worktreeId}`,
            workspaceStatus
          })
          return worktreeStatusWrite.interpret(reply).accepted
        }
      ),
    [write]
  )

  const setWorktreePin = useCallback(
    (item: Worktree, isPinned: boolean, wasPinned: boolean) =>
      write(item, { isPinned }, { isPinned: wasPinned }, async (client) => {
        const reply = await worktreePinWrite.request(client, {
          worktree: `id:${item.worktreeId}`,
          isPinned
        })
        return worktreePinWrite.interpret(reply).accepted
      }),
    [write]
  )

  return { setWorktreePin, setWorktreeUnread, setWorktreeStatus }
}
