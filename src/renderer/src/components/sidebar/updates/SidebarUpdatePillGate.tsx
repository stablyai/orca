import React, { Suspense, useCallback, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import { selectHasSidebarUpdatePill, type PillSession } from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const [session, setSession] = useState<PillSession | null>(null)
  const [rev, setRev] = useState(0)
  const show = useAppStore(
    useCallback((s) => (void rev, selectHasSidebarUpdatePill(s, session)), [session, rev])
  )
  return show ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill
        session={session}
        onSessionChange={setSession}
        onDismissed={() => setRev((n) => n + 1)}
      />
    </Suspense>
  ) : null
})
