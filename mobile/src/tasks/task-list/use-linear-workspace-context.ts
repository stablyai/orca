import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { reconcileTeamSelection } from '../item-detail/mobile-tasks-reviewer-linear'
import {
  resolveLinearStatusWorkspaceId,
  syncTaskHydrationLinearWorkspace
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
  | 'setLinearTeams'
  | 'setLinearWorkspaces'
  | 'setSelectedLinearTeamIds'
  | 'setSelectedLinearWorkspaceId'
  | 'tasksSupported'
>) {
  const queryClient = useQueryClient()
  const linearContextRequestIdRef = useRef(0)
  const teamsWorkspaceIdRef = useRef<string | null>(null)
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
    let readWorkspaceId = teamsWorkspaceIdRef.current
    try {
      // Untagged like the team and issue reads, so all of them follow the same host; account writes only
      // go out once the bound host is confirmed as that same tracker host.
      const statusReply = await linearAccountStatusRead.request(client)
      if (!isCurrent()) {
        return
      }
      const status = linearAccountStatusRead.interpret(statusReply)
      setLinearConnected(status.connected === true)
      if (status.connected !== true) {
        setLinearWorkspaces([])
        setLinearTeams([])
        setSelectedLinearTeamIds(new Set())
        setSelectedLinearWorkspaceId(null)
        syncTaskHydrationLinearWorkspace(queryClient, hostId, null)
        return
      }
      const workspaces = status.workspaces ?? []
      const workspaceId = resolveLinearStatusWorkspaceId(status)
      readWorkspaceId = workspaceId
      setLinearWorkspaces(workspaces)
      setSelectedLinearWorkspaceId(workspaceId)
      syncTaskHydrationLinearWorkspace(queryClient, hostId, workspaceId)

      const teamsReply = await linearWorkspaceTeamListRead.request(client, {
        workspaceId: workspaceId ?? undefined
      })
      if (!isCurrent()) {
        return
      }
      const teams = linearWorkspaceTeamListRead.interpret(teamsReply)
      teamsWorkspaceIdRef.current = workspaceId
      setLinearTeams(teams)
      setSelectedLinearTeamIds(reconcileTeamSelection(teams, defaultLinearTeamSelectionRef.current))
    } catch (err) {
      if (isCurrent()) {
        // Another workspace's team filter would hide every issue of this one.
        if (readWorkspaceId !== teamsWorkspaceIdRef.current) {
          setLinearTeams([])
          setSelectedLinearTeamIds(new Set())
        }
        throw err
      }
    }
  }, [client, clientRef, connState, hostId, queryClient, tasksSupported])

  return { beginLinearWorkspaceSwitch, loadLinearContext }
}
