import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { failedWithConnection } from '../../transport/rpc/lost-reply'
import { reconcileTeamSelection } from '../item-detail/mobile-tasks-reviewer-linear'
import {
  resolveLinearStatusWorkspaceId,
  syncTaskHydrationLinear
} from '../screen-state/task-queries'
import { linearAccountStatusRead, linearWorkspaceTeamListRead } from './mobile-task-list-operations'
import type { ProviderLoadActionsInput } from './use-mobile-tasks-provider-load-actions'

/** The host's Linear workspace and its teams; the newest read or pick wins over any still out. */
export function useLinearWorkspaceContext({
  client,
  clientRef,
  connState,
  defaultLinearTeamSelectionRef,
  hostId,
  setLinearConnected,
  setLinearNeedsReconnect,
  setLinearTeams,
  setLinearWorkspaces,
  setSelectedLinearTeamIds,
  setSelectedLinearWorkspaceId,
  tasksSupported
}: Pick<
  ProviderLoadActionsInput,
  | 'client'
  | 'clientRef'
  | 'connState'
  | 'defaultLinearTeamSelectionRef'
  | 'hostId'
  | 'setLinearConnected'
  | 'setLinearNeedsReconnect'
  | 'setLinearTeams'
  | 'setLinearWorkspaces'
  | 'setSelectedLinearTeamIds'
  | 'setSelectedLinearWorkspaceId'
  | 'tasksSupported'
>) {
  const queryClient = useQueryClient()
  const linearContextRequestIdRef = useRef(0)
  const linearWorkspaceSwitchRef = useRef<{ pending: boolean; done: Promise<void> } | null>(null)
  // Not in the cleanup: a pick made just before leaving the screen still has to reach the host.
  useLayoutEffect(() => {
    linearContextRequestIdRef.current += 1
    linearWorkspaceSwitchRef.current = null
  }, [client, connState, hostId, tasksSupported])

  /** The latest pick owns the workspace: until its write ends, no status read may name another. */
  const beginLinearWorkspaceSwitch = useCallback(() => {
    const earlier = linearWorkspaceSwitchRef.current?.done
    let settle = (): void => {}
    const latest = {
      pending: true,
      done: new Promise<void>((resolve) => {
        settle = resolve
      })
    }
    linearWorkspaceSwitchRef.current = latest
    linearContextRequestIdRef.current += 1
    return {
      earlier,
      isCurrent: () => linearWorkspaceSwitchRef.current === latest,
      finish: () => {
        latest.pending = false
        settle()
      }
    }
  }, [])

  const loadLinearContext = useCallback(async (): Promise<void> => {
    if (
      !client ||
      connState !== 'connected' ||
      !tasksSupported ||
      linearWorkspaceSwitchRef.current?.pending
    ) {
      return
    }
    const requestId = ++linearContextRequestIdRef.current
    const isCurrent = () =>
      clientRef.current === client && linearContextRequestIdRef.current === requestId
    try {
      // Untagged like the team and issue reads, so all of them follow the same host; account writes only
      // go out once the bound host is confirmed as that same tracker host.
      const statusReply = await linearAccountStatusRead.request(client)
      if (!isCurrent()) {
        return
      }
      const status = linearAccountStatusRead.interpret(statusReply)
      const needsReconnect = status.connected === true && Boolean(status.credentialError)
      setLinearConnected(status.connected === true)
      setLinearNeedsReconnect(needsReconnect)
      if (status.connected !== true) {
        setLinearWorkspaces([])
        setLinearTeams([])
        setSelectedLinearTeamIds(new Set())
        setSelectedLinearWorkspaceId(null)
        syncTaskHydrationLinear(queryClient, hostId, {
          linearWorkspaceId: null,
          linearNeedsReconnect: false
        })
        return
      }
      const workspaces = status.workspaces ?? []
      const workspaceId = resolveLinearStatusWorkspaceId(status)
      setLinearWorkspaces(workspaces)
      setSelectedLinearWorkspaceId(workspaceId)
      syncTaskHydrationLinear(queryClient, hostId, {
        linearWorkspaceId: workspaceId,
        linearNeedsReconnect: needsReconnect
      })

      const teamsReply = await linearWorkspaceTeamListRead.request(client, {
        workspaceId: workspaceId ?? undefined
      })
      if (!isCurrent()) {
        return
      }
      const teams = linearWorkspaceTeamListRead.interpret(teamsReply)
      setLinearTeams(teams)
      setSelectedLinearTeamIds(reconcileTeamSelection(teams, defaultLinearTeamSelectionRef.current))
      if (!needsReconnect) {
        return
      }
      // Linear may have accepted the login again for the teams, which clears the refusal on the host.
      const recheckReply = await linearAccountStatusRead.request(client).catch(() => null)
      if (!isCurrent() || !recheckReply) {
        return
      }
      const recheck = linearAccountStatusRead.interpret(recheckReply)
      const linearNeedsReconnect = recheck.connected === true && Boolean(recheck.credentialError)
      setLinearNeedsReconnect(linearNeedsReconnect)
      syncTaskHydrationLinear(queryClient, hostId, {
        linearWorkspaceId: workspaceId,
        linearNeedsReconnect
      })
    } catch (err) {
      if (!(await failedWithConnection(client)) && isCurrent()) {
        throw err
      }
    }
  }, [client, clientRef, connState, hostId, queryClient, tasksSupported])

  return { beginLinearWorkspaceSwitch, loadLinearContext }
}
