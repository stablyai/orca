import React, { Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  agentCliUpdateCardMemoryRev,
  subscribeAgentCliUpdateCardMemory
} from '@/components/agent-cli-update/agent-cli-update-card-offer'
import { useAppStoreKey, useAppStoreKeys3 } from '@/store/use-app-store-keys'
import {
  classifyAppKind,
  selectHasSidebarUpdatePill,
  selectPillCooldownWakeAt,
  type PillSession
} from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const [session, setSession] = useState<PillSession | null>(null)
  const [localRev, setLocalRev] = useState(0)
  const memoryRev = useSyncExternalStore(
    subscribeAgentCliUpdateCardMemory,
    agentCliUpdateCardMemoryRev,
    agentCliUpdateCardMemoryRev
  )
  const rev = localRev + memoryRev
  const hasAppUpdate = useAppStoreKeys3(
    'updateStatus',
    'dismissedUpdateVersion',
    'updateUserInitiatedCycle',
    (status, dismissed, initiated) =>
      !!classifyAppKind(status, dismissed, initiated, isPairedWebClientWindow())
  )
  const show = useAppStoreKey(
    'agentCliUpdates',
    useCallback(
      (hosts) => selectHasSidebarUpdatePill(hasAppUpdate, hosts, session, undefined, rev),
      [hasAppUpdate, session, rev]
    )
  )
  const wakeAt = useAppStoreKey(
    'agentCliUpdates',
    useCallback((hosts) => selectPillCooldownWakeAt(hosts, rev), [rev])
  )
  useEffect(() => {
    if (!wakeAt) {
      return
    }
    const delay = Math.min(86_400_000, Math.max(0, wakeAt - Date.now()))
    const id = window.setTimeout(() => setLocalRev((n) => n + 1), delay)
    return () => window.clearTimeout(id)
  }, [wakeAt])
  return show ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill
        rev={rev}
        session={session}
        onSessionChange={setSession}
        onDismissed={() => setLocalRev((n) => n + 1)}
      />
    </Suspense>
  ) : null
})
