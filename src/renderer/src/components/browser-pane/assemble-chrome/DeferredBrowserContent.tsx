import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useAppStoreEntry, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { readBrowserMemorySaverPolicy } from '../../../../../shared/browser/guest-lifecycle/browser-memory-saver'
import { useBrowserGuestPaintRetention } from '../host-guest/retention/browser-guest-paint-retention'
import { useAnyBrowserPageMountAdmission } from '../host-guest/retention/browser-page-mount-admission'

export function useBrowserOverlayPaintable(
  browserTab: BrowserWorkspace,
  isActive: boolean
): boolean {
  const browserPageIds =
    browserTab.pageIds && browserTab.pageIds.length > 0
      ? browserTab.pageIds
      : [browserTab.activePageId ?? browserTab.id]
  const needsGuestPaint = useBrowserGuestPaintRetention(browserPageIds)
  const isMountAdmitted = useAnyBrowserPageMountAdmission(browserPageIds)
  return isActive || needsGuestPaint || isMountAdmitted
}

export function DeferredBrowserContent({
  mountEligible,
  retainMounted = true,
  workspaceId,
  children
}: {
  mountEligible: boolean
  retainMounted?: boolean
  workspaceId?: string
  children: ReactNode
}): React.JSX.Element | null {
  const [hasCommittedMount, setHasCommittedMount] = useState(false)
  // Document guests live inside their pane. Only ordinary webviews survive a chrome unmount.
  const retainPreview = useAppStoreEntry(
    'browserPagesByWorkspace',
    hasCommittedMount && !retainMounted ? (workspaceId ?? null) : null,
    (pages) => pages?.some((page) => page.docLocation) ?? false
  )

  // Document guests do not participate in main's browser-page idle scheduler.
  const hiddenPreview = retainPreview && !mountEligible
  const hiddenAt = useRef<number | null>(null)
  const idleMs = useAppStoreKeyWhen(
    hiddenPreview,
    'settings',
    (settings) => {
      const policy = readBrowserMemorySaverPolicy(settings)
      return policy.enabled ? policy.idleMs : null
    },
    null
  )
  useEffect(() => {
    if (!hiddenPreview) {
      hiddenAt.current = null
      return
    }
    if (hiddenAt.current === null) {
      hiddenAt.current = performance.now()
    }
    if (idleMs === null) {
      return
    }
    const remaining = idleMs - (performance.now() - hiddenAt.current)
    const timer = window.setTimeout(() => setHasCommittedMount(false), Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [hiddenPreview, idleMs])

  const retain = retainMounted || retainPreview
  useLayoutEffect(() => {
    if (!retain) {
      setHasCommittedMount(false)
    } else if (mountEligible && !hasCommittedMount) {
      setHasCommittedMount(true)
    }
  }, [hasCommittedMount, mountEligible, retain])
  return mountEligible || (retain && hasCommittedMount) ? <>{children}</> : null
}
