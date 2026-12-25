import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  workspaceForkSessions,
  workspaceLiveForkRows,
  workspaceSleepingForkRows,
  type WorkspaceForkSession
} from './workspace-fork-sessions'

function readForkSessions(
  ...args: Parameters<typeof workspaceForkSessions> extends [unknown, ...infer Rest] ? Rest : never
): WorkspaceForkSession[] {
  return workspaceForkSessions(useAppStore.getState(), ...args)
}

/** The Claude and Codex conversations a workspace, or one of its panes, can fork right now. */
export function useWorkspaceForkSessions(
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  paneKey: string | undefined
): WorkspaceForkSession[] {
  const live = useAppStoreKey(
    'agentStatusByPaneKey',
    useShallow((statuses) => workspaceLiveForkRows(statuses, worktreeId))
  )
  const sleeping = useAppStoreKey(
    'sleepingAgentSessionsByPaneKey',
    useShallow((records) => workspaceSleepingForkRows(records, worktreeId))
  )
  return useMemo(
    () => (hostId ? readForkSessions(worktreeId, hostId, paneKey, { live, sleeping }) : []),
    [hostId, worktreeId, paneKey, live, sleeping]
  )
}
