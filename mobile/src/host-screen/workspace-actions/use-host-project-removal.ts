import { useCallback, useLayoutEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import * as z from 'zod'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { triggerError, triggerMediumImpact } from '../../platform/haptics/haptics'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import type { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { forgetRemovedServerProject } from '../catalog/forget-removed-server-project'
import type { FetchWorktreesOptions } from '../catalog/held-action-error'
import {
  HOME_WORKTREE_COUNTS_FAMILY,
  refetchHostFamiliesAfterInFlight
} from '../catalog/host-list-queries'
import { homeWslHostRowsQuery } from '../../home/home-wsl-host-queries'

// The host stops the project's terminals within 10 s before it answers; desktop's own budget for repo.rm.
const REMOVE_PROJECT_TIMEOUT_MS = 15_000

const repoRemove = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'repo.remove',
    method: 'repo.rm',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('removed-repo', z.looseObject({ removed: z.literal(true) }))
  })
)

type Translate = ReturnType<typeof useMobileTranslation>

// Home's own reads of a host's desktop rows; the screen's refresh is a no-op while Home draws the list.
const HOME_ROW_FAMILIES = [HOME_WORKTREE_COUNTS_FAMILY, homeWslHostRowsQuery.family]

/** Who the removal reaches: the row's owner, and for a server row the paired desktop that relays it. */
export type ProjectRemovalTarget = {
  hostName: string
  desktopName: string
  /** A server row's own status gates; null for the desktop's own rows. */
  serverGates: HostStatusGates | null
}

/** Desktop's Remove project for a phone row's project: Orca forgets it on that host; files stay on disk. */
export function useHostProjectRemoval(args: {
  clientForRow: (item: Worktree) => RpcClient | null
  fetchWorktrees: (options?: FetchWorktreesOptions) => Promise<void>
  hostCapabilities: readonly string[]
  hostStatusKnown: boolean
  hostId: string | undefined
  state: HostScreenState
}) {
  const { clientForRow, fetchWorktrees, hostCapabilities, hostStatusKnown, hostId, state } = args
  const { setActionError, setLastKnownWorktrees, setServerWorkspaces, setWorktrees } = state
  const queryClient = useQueryClient()
  const desktopAdmits = hostCapabilities.includes(MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY)
  // A late answer must not land on the screen of a host the user switched to meanwhile; a layout
  // effect updates the ref inside the switch's commit, before any awaited result can resume.
  const currentHostId = useRef(hostId)
  useLayoutEffect(() => {
    currentHostId.current = hostId
  }, [hostId])

  const removeProject = useCallback(
    async (row: Worktree, target: ProjectRemovalTarget, t: Translate) => {
      // The desktop admits the phone's call, and a relayed server checks it again against its own list.
      const { serverGates } = target
      // An unread or unreadable server status is unknown, not outdated: it reads as unreachable below.
      const serverKnown =
        serverGates === null || (serverGates.statusReadable && !serverGates.statusPending)
      const serverAdmits =
        serverGates?.hostCapabilities.includes(MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY) ?? true
      const outdatedHost = !hostStatusKnown
        ? null
        : !desktopAdmits
          ? target.desktopName
          : serverKnown && !serverAdmits
            ? target.hostName
            : null
      const rowClient = clientForRow(row)
      if (outdatedHost !== null || !hostStatusKnown || !serverKnown || !rowClient) {
        triggerError()
        setActionError(
          outdatedHost !== null
            ? t(
                'hostScreen.removeProject.needsUpdate',
                'Update Orca on {{host}} to remove projects from your phone.',
                { host: outdatedHost }
              )
            : t('hostScreen.removeProject.unreachable', '{{host}} can’t be reached right now.', {
                host: hostStatusKnown ? target.hostName : target.desktopName
              })
        )
        return
      }
      const startedOn = currentHostId.current
      const stillHere = () => currentHostId.current === startedOn
      let failed = false
      try {
        repoRemove.interpret(
          await repoRemove.request(
            rowClient,
            { repo: `id:${row.repoId}` },
            { timeoutMs: REMOVE_PROJECT_TIMEOUT_MS }
          )
        )
        if (serverGates !== null && row.hostId) {
          // A failed or older server read must not bring it back.
          forgetRemovedServerProject(queryClient, {
            serverHostId: row.hostId,
            repoId: row.repoId
          })
        }
        if (!stillHere()) {
          return
        }
        triggerMediumImpact()
        const sameProject = (entry: Worktree) =>
          entry.repoId === row.repoId && entry.hostId === row.hostId
        const drop = (list: readonly Worktree[]) => list.filter((entry) => !sameProject(entry))
        setWorktrees(drop)
        setLastKnownWorktrees(drop)
        setServerWorkspaces((prev) => ({ ...prev, worktrees: drop(prev.worktrees) }))
      } catch (error) {
        if (!stillHere()) {
          return
        }
        failed = true
        triggerError()
        const reason = errorMessage(error)
        setActionError(
          `${t('hostScreen.removeProject.failed', 'Failed to remove project')}: ${reason}`
        )
      } finally {
        if (startedOn) {
          refetchHostFamiliesAfterInFlight(queryClient, startedOn, HOME_ROW_FAMILIES)
        }
        if (stillHere()) {
          void fetchWorktrees({ serverRows: true, keepActionError: failed })
        }
      }
    },
    [desktopAdmits, hostStatusKnown, clientForRow, fetchWorktrees, queryClient]
  )

  return { removeProject }
}
