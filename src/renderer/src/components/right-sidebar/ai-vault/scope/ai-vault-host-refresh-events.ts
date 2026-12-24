// The panel's automatic refreshes: each is a poll, which never wakes or keeps awake an idle host.
import { useEffect, useRef } from 'react'
import { onWorkspaceCleanupRunFinished } from '@/components/workspace-cleanup/events/workspace-cleanup-run-finished-window-event'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useAiVaultNewSessionRescan } from '../scanning/ai-vault-new-session-rescan'
import type { RuntimeHostContacts } from './ai-vault-host-scope'

type AiVaultAutomaticRefresh = (args: {
  background: boolean
  force: boolean
  poll: boolean
}) => Promise<void>

/** Rescans once when contact is regained with a host the shown scan could not reach, after that scan was requested. */
function useAiVaultRuntimeHostRecoveryRefresh(
  runtimeHostIssueContacts: RuntimeHostContacts | undefined,
  refresh: AiVaultAutomaticRefresh
): void {
  useEffect(() => {
    if (!runtimeHostIssueContacts) {
      return undefined
    }
    const rescan = (): void => void refresh({ background: true, force: false, poll: true })
    // Contact regained while the scan ran counts too.
    for (const [environmentId, contact] of runtimeHostIssueContacts) {
      if (runtimeHostContactRegainedSince(contact, environmentId)) {
        rescan()
        return undefined
      }
    }
    const unsubscribes: (() => void)[] = []
    const stop = (): void => unsubscribes.splice(0).forEach((unsubscribe) => unsubscribe())
    for (const environmentId of runtimeHostIssueContacts.keys()) {
      unsubscribes.push(
        subscribeRuntimeHostContactRegained(environmentId, () => {
          stop()
          rescan()
        })
      )
    }
    return stop
  }, [runtimeHostIssueContacts, refresh])
}

export function useAiVaultSessionHostRefreshEvents(
  error: string | null,
  refresh: AiVaultAutomaticRefresh,
  runtimeHostIssueContacts: RuntimeHostContacts | undefined,
  invalidateTransient?: () => void
): void {
  const sshConnectedGeneration = useAppStoreKey('sshConnectedGeneration')
  const sshGenerationRef = useRef(sshConnectedGeneration)
  useEffect(() => {
    if (sshConnectedGeneration <= sshGenerationRef.current) {
      return
    }
    sshGenerationRef.current = sshConnectedGeneration
    if (error !== null) {
      void refresh({ background: true, force: false, poll: true })
    }
  }, [sshConnectedGeneration, error, refresh])

  useAiVaultRuntimeHostRecoveryRefresh(runtimeHostIssueContacts, refresh)

  const requestRescan = useAiVaultNewSessionRescan(
    refresh,
    invalidateTransient ? 'transient-local' : 'history'
  )
  useEffect(() => {
    if (!invalidateTransient) {
      return
    }
    return window.api.aiVault.onLocalSessionDeleted?.((reason) => {
      if (reason === 'already-absent') {
        // Reconcile a stale row without blanking the list or bypassing the focus budget.
        requestRescan()
        return
      }
      invalidateTransient()
      void refresh({ background: true, force: false, poll: true })
    })
  }, [invalidateTransient, refresh, requestRescan])

  // Refocus checks the shared host cache without forcing another transcript scan.
  useEffect(() => {
    const onRefocus = (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      // Imported chats has no shared host cache. Use the same budget as in-app launches.
      if (invalidateTransient) {
        requestRescan()
        return
      }
      void refresh({ background: true, force: false, poll: true })
    }
    const unsubscribeWindowFocus = window.api.aiVault.onWindowFocused?.(onRefocus)
    document.addEventListener('visibilitychange', onRefocus)
    return () => {
      unsubscribeWindowFocus?.()
      document.removeEventListener('visibilitychange', onRefocus)
    }
  }, [refresh, invalidateTransient, requestRescan])

  // Workspace cleanup can delete transcripts of deleted workspaces while this list is open.
  useEffect(
    () =>
      onWorkspaceCleanupRunFinished(({ environmentId, run }) => {
        // Imported chats already reconcile absences through their budgeted local notification.
        const reconcileHistory = !invalidateTransient && (run.chatHistory?.alreadyAbsent ?? 0) > 0
        if ((run.chatHistory?.deleted ?? 0) > 0 || reconcileHistory) {
          if (environmentId === null) {
            invalidateTransient?.()
          }
          void refresh({ background: true, force: false, poll: true })
        }
      }),
    [invalidateTransient, refresh]
  )
}
