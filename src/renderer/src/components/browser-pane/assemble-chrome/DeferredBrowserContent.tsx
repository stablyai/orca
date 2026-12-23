import {
  createContext,
  useContext,
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { readBrowserMemorySaverPolicy } from '../../../../../shared/browser/guest-lifecycle/browser-memory-saver'
import { browserGuestActivity } from '../host-guest/browser-guest-activity'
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

type MountProps = {
  mountEligible: boolean
  retainMounted: boolean
  children: ReactNode
}

const PreviewCount = createContext<Dispatch<SetStateAction<number>> | null>(null)

// Ordinary webviews outlive their chrome. Document guests need the whole pane to stay mounted.
export function DeferredBrowserWorkspace({
  mountEligible,
  retainMounted,
  children
}: MountProps): React.JSX.Element {
  const [previews, setPreviews] = useState(0)
  return (
    <DeferredBrowserContent
      mountEligible={mountEligible}
      retainMounted={retainMounted || previews > 0}
    >
      <PreviewCount value={setPreviews}>{children}</PreviewCount>
    </DeferredBrowserContent>
  )
}

let pendingReading: Promise<number | null> | undefined

function readAwakeTime(): Promise<number | null> {
  pendingReading ??= window.api.browser
    .getMemorySaverTime()
    .catch(() => null)
    .finally(() => {
      pendingReading = undefined
    })
  return pendingReading
}

function schedulePreviewDiscard(
  pageId: string,
  hiddenAt: RefObject<Promise<number | null> | null>,
  idleMs: number,
  discard: () => void
): () => void {
  let cancelled = false
  let timer: number | undefined
  const check = async (): Promise<void> => {
    const [since, now] = await Promise.all([hiddenAt.current, readAwakeTime()])
    if (cancelled) {
      return
    }
    if (now === null) {
      timer = window.setTimeout(check, 60_000)
      return
    }
    if (since === null) {
      hiddenAt.current = Promise.resolve(now)
    }
    // Renderer timers can advance during suspend. Recheck main's awake clock on every wake.
    const remaining = (since ?? now) + idleMs - now
    if (remaining > 0) {
      // A dark wake can run renderer timers while the awake clock is still paused.
      timer = window.setTimeout(check, Math.max(1_000, remaining))
      return
    }
    // The URL scheduler excludes document schemes even when a document has no edits.
    const reason = browserGuestActivity.get(pageId)?.protectionReason
    if (reason && reason !== 'url' && reason !== 'clean' && reason !== 'gone') {
      timer = window.setTimeout(check, 60_000)
      return
    }
    discard()
  }
  void check()
  return () => {
    cancelled = true
    window.clearTimeout(timer)
  }
}

export function DeferredBrowserContent({
  mountEligible,
  retainMounted,
  previewPageId,
  children
}: MountProps & { previewPageId?: string }): React.JSX.Element | null {
  const [hasCommittedMount, setHasCommittedMount] = useState(false)
  const retain = retainMounted || Boolean(previewPageId)
  const mounted = mountEligible || (retain && hasCommittedMount)
  const setPreviews = useContext(PreviewCount)
  useLayoutEffect(() => {
    if (!previewPageId || !mounted || !setPreviews) {
      return
    }
    setPreviews((count) => count + 1)
    return () => setPreviews((count) => count - 1)
  }, [mounted, previewPageId, setPreviews])

  const hiddenPreview = mounted && !mountEligible && !retainMounted ? previewPageId : undefined
  const hiddenAt = useRef<Promise<number | null> | null>(null)
  const idleMs = useAppStoreKeyWhen(
    Boolean(hiddenPreview),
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
      hiddenAt.current = readAwakeTime()
    }
    if (idleMs === null) {
      return
    }
    return schedulePreviewDiscard(hiddenPreview, hiddenAt, idleMs, () =>
      setHasCommittedMount(false)
    )
  }, [hiddenPreview, idleMs])

  useLayoutEffect(() => {
    if (!retain) {
      setHasCommittedMount(false)
    } else if (mountEligible && !hasCommittedMount) {
      setHasCommittedMount(true)
    }
  }, [hasCommittedMount, mountEligible, retain])
  return mounted ? <>{children}</> : null
}
