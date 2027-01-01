import { useCallback, useEffect, useRef } from 'react'
import type { ClosedThread } from '../../../../src/shared/threads/thread-wire'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { AgentListRow } from '../agent-list-rows'
import { reopenThread } from './reopen-thread'
import { failToast } from '../../components/feedback/fail-toast'

/** Opens a thread whose tab is gone, unless the user has left or picked another by the time it is back. */
export function useReopenThread(
  clients: readonly { hostId: string; client: RpcClient }[],
  focused: boolean,
  showToast: (message: string) => void,
  /** Its tab is there again, whether or not the user is still waiting for it. */
  onReopened: (row: AgentListRow) => void
): (row: AgentListRow, thread: ClosedThread) => Promise<void> {
  const t = useMobileTranslation()
  const openMobileSession = useOpenMobileSession()
  const attempt = useRef(0)
  // Read when a row is tapped, so a reconnect gives the rows no new handler.
  const clientsRef = useRef(clients)
  useEffect(() => {
    clientsRef.current = clients
  }, [clients])
  useEffect(() => {
    if (!focused) {
      attempt.current += 1
    }
  }, [focused])
  return useCallback(
    async (row, thread) => {
      const own = ++attempt.current
      const { hostId, entry } = row
      const client = clientsRef.current.find((candidate) => candidate.hostId === hostId)?.client
      if (!client) {
        return
      }
      showToast(t('agents.threads.reopening', 'Reopening…'))
      const executionHost = entry.executionHost?.id
      const result = await reopenThread(
        { hostId, executionHost, id: thread.id },
        {
          client: executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client,
          thread
        }
      )
      if (result.kind === 'opened') {
        onReopened(row)
      }
      if (own !== attempt.current) {
        return
      }
      if (result.kind === 'failed') {
        failToast(showToast, result.message)
        return
      }
      openMobileSession({
        hostId,
        worktreeId: result.worktreeId,
        name: entry.workspaceName,
        ...(executionHost ? { executionHost } : {}),
        // As any thread opened from this list: Back returns to it.
        standalone: true,
        ...(result.paneKey ? { paneKey: result.paneKey } : {})
      })
    },
    [onReopened, openMobileSession, showToast, t]
  )
}
