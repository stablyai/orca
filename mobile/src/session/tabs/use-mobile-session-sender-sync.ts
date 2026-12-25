import { useCallback, useEffect, useRef } from 'react'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { isSafeSenderScope } from '../native-chat/transcript/agent-messages/mobile-agent-sender-validation'
import { mobileAgentSenderStore } from '../native-chat/transcript/agent-messages/mobile-agent-sender-store'
import type { SessionTabsResult } from './mobile-session-tabs'
import type { SessionTabsStreamSource } from './mobile-session-tabs-stream-health-types'

export type { SessionTabsStreamSource }

export function useMobileSessionSenderSync(hostId: string, worktreeId: string) {
  const senderHostKey = hostBotsKey(hostId, useWorkspaceExecutionHost())
  const senderScopeKey = `${senderHostKey}\0${worktreeId}`
  const lastSenderScopeRef = useRef({ scopeKey: senderScopeKey, worktree: worktreeId })
  const disposedRef = useRef(false)
  const ownedScopeRef = useRef<{
    scopeKey: string
    owner: symbol
    scopes: Set<string>
  } | null>(null)

  useEffect(() => {
    disposedRef.current = false
    const owner = Symbol('mobile-session-sender-sync')
    const scopes = new Set<string>([worktreeId])
    if (lastSenderScopeRef.current.scopeKey === senderScopeKey) {
      scopes.add(lastSenderScopeRef.current.worktree)
    }
    for (const scope of scopes) {
      mobileAgentSenderStore.retainScope(senderHostKey, scope, owner)
    }
    ownedScopeRef.current = { scopeKey: senderScopeKey, owner, scopes }
    return () => {
      disposedRef.current = true
      for (const scope of scopes) {
        mobileAgentSenderStore.releaseScope(senderHostKey, scope, owner)
      }
      if (ownedScopeRef.current?.owner === owner) {
        ownedScopeRef.current = null
      }
    }
  }, [senderHostKey, senderScopeKey, worktreeId])

  const recordAppliedWorktree = useCallback(
    (worktree: string): boolean => {
      const owned = ownedScopeRef.current
      if (
        disposedRef.current ||
        !isSafeSenderScope(worktree) ||
        (owned !== null && owned.scopeKey !== senderScopeKey)
      ) {
        return false
      }
      lastSenderScopeRef.current = { scopeKey: senderScopeKey, worktree }
      if (owned && !owned.scopes.has(worktree)) {
        owned.scopes.add(worktree)
        mobileAgentSenderStore.retainScope(senderHostKey, worktree, owned.owner)
      }
      return true
    },
    [senderHostKey, senderScopeKey]
  )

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
      if (!recordAppliedWorktree(result.worktree)) {
        return
      }
      // Sender scopes order by their own (epoch, revision); apply on receipt before tab gates can drop the frame.
      mobileAgentSenderStore.applySessionTabsResult(senderHostKey, result, source, listFence)
    },
    [recordAppliedWorktree, senderHostKey]
  )

  const observeListSenderResult = useCallback(
    (result: SessionTabsResult, listFence?: number): void => {
      if (!recordAppliedWorktree(result.worktree)) {
        return
      }
      mobileAgentSenderStore.applySessionTabsResult(
        senderHostKey,
        result,
        'superseded-list',
        listFence
      )
    },
    [recordAppliedWorktree, senderHostKey]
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
    const owned = ownedScopeRef.current
    if (disposedRef.current || (owned !== null && owned.scopeKey !== senderScopeKey)) {
      return
    }
    mobileAgentSenderStore.noteSenderSyncFailure(senderHostKey, currentScopeWorktree())
  }, [currentScopeWorktree, senderHostKey, senderScopeKey])

  return {
    applySenderResult,
    observeListSenderResult,
    captureListSenderFence,
    hasSenderSyncNeed,
    noteSenderSyncFailure
  }
}
