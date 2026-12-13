import React, { Suspense, useCallback, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import {
  selectHasSidebarUpdatePill,
  selectPillCooldownWakeAt,
  type PillSession
} from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const [session, setSession] = useState<PillSession | null>(null)
  const [rev, setRev] = useState(0)
  const show = useAppStore(
    useCallback((s) => selectHasSidebarUpdatePill(s, session, undefined, rev), [session, rev])
  )
  const wakeAt = useAppStore(useCallback((s) => selectPillCooldownWakeAt(s, undefined, rev), [rev]))
  useEffect(() => {
    if (!wakeAt) {
      return
    }
    const delay = Math.min(86_400_000, Math.max(0, wakeAt - Date.now()))
    const id = window.setTimeout(() => setRev((n) => n + 1), delay)
    return () => window.clearTimeout(id)
  }, [wakeAt])
  return show ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill
        rev={rev}
        session={session}
        onSessionChange={setSession}
        onDismissed={() => setRev((n) => n + 1)}
      />
    </Suspense>
  ) : null
})
