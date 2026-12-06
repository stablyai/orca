import { useCallback, useRef } from 'react'
import { hostBotsKey } from '../../bots/host-bots-read'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { mobileAgentSenderStore } from '../native-chat/transcript/agent-messages/mobile-agent-sender-store'
import type { SessionTabsResult } from './mobile-session-tabs'
import type { SessionTabsStreamSource } from './mobile-session-tabs-stream-health-types'

export type { SessionTabsStreamSource }

export function useMobileSessionSenderSync(hostId: string, worktreeId: string) {
  const senderHostKey = hostBotsKey(hostId, useWorkspaceExecutionHost())
  const senderScopeKey = `${senderHostKey}\0${worktreeId}`
  const lastSenderScopeRef = useRef({ scopeKey: senderScopeKey, worktree: worktreeId })

  const currentScopeWorktree = useCallback(
    (): string =>
      lastSenderScopeRef.current.scopeKey === senderScopeKey
        ? lastSenderScopeRef.current.worktree
        : worktreeId,
    [senderScopeKey, worktreeId]
  )

  const applySenderResult = useCallback(
    (
      result: SessionTabsResult,
      source?: SessionTabsStreamSource | 'superseded-list',
      listFence?: number
    ): void => {
      lastSenderScopeRef.current = { scopeKey: senderScopeKey, worktree: result.worktree }
      // Sender scopes order by their own (epoch, revision); apply on receipt before tab gates can drop the frame.
      mobileAgentSenderStore.applySessionTabsResult(senderHostKey, result, source, listFence)
    },
    [senderHostKey, senderScopeKey]
  )

  const observeListSenderResult = useCallback(
    (result: SessionTabsResult, listFence?: number): void => {
      lastSenderScopeRef.current = { scopeKey: senderScopeKey, worktree: result.worktree }
      mobileAgentSenderStore.applySessionTabsResult(
        senderHostKey,
        result,
        'superseded-list',
        listFence
      )
    },
    [senderHostKey, senderScopeKey]
  )

  const captureListSenderFence = useCallback(
    (): number => mobileAgentSenderStore.captureListFence(),
    []
  )

  const hasSenderSyncNeed = useCallback(
    (): boolean => mobileAgentSenderStore.needsSenderSync(senderHostKey, currentScopeWorktree()),
    [currentScopeWorktree, senderHostKey]
  )

  const noteSenderSyncFailure = useCallback((): void => {
    mobileAgentSenderStore.noteSenderSyncFailure(senderHostKey, currentScopeWorktree())
  }, [currentScopeWorktree, senderHostKey])

  return {
    applySenderResult,
    observeListSenderResult,
    captureListSenderFence,
    hasSenderSyncNeed,
    noteSenderSyncFailure
  }
}
