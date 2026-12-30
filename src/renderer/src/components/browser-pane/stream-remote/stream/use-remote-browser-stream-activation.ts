import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useEffect } from 'react'
import { useWindowStreamVisible } from '@/lib/window-activity/use-window-stream-visibility'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'

type RemoteBrowserStreamActivationOptions = {
  activeRuntimeEnvironmentId: string
  browserPageId: string
  clearPendingRemoteInput: () => void
  isActive: boolean
  lifecycle: Pick<RemoteBrowserStreamLifecycle, 'open' | 'contactRegained'>
  reopenNonce: number
  runtimeWorktree: string
  /** The page is an optimistic stage; the host has not published it, so there is nothing to open. */
  stagedPage?: boolean
}

export function useRemoteBrowserStreamActivation({
  activeRuntimeEnvironmentId,
  browserPageId,
  clearPendingRemoteInput,
  isActive,
  lifecycle,
  reopenNonce,
  runtimeWorktree,
  stagedPage = false
}: RemoteBrowserStreamActivationOptions): void {
  const windowVisibleForStream = useWindowStreamVisible()

  useEffect(() => {
    // Staged pages have a pending create; opening another host page would race it and risk closing the optimistic tab.
    if (!isActive || !windowVisibleForStream || stagedPage) {
      return
    }
    const closeStream = lifecycle.open()
    const unsubscribe = subscribeRuntimeHostContactRegained(activeRuntimeEnvironmentId, () =>
      lifecycle.contactRegained()
    )
    return () => {
      unsubscribe()
      closeStream()
      clearPendingRemoteInput()
    }
  }, [
    // The stable lifecycle reads identity through refs; these values trigger the required reopen.
    activeRuntimeEnvironmentId,
    browserPageId,
    clearPendingRemoteInput,
    isActive,
    lifecycle,
    reopenNonce,
    runtimeWorktree,
    stagedPage,
    windowVisibleForStream
  ])
}
