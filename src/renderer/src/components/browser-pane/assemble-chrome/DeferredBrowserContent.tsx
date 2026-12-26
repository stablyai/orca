import {
  createContext,
  useContext,
  type Dispatch,
  type SetStateAction,
  useLayoutEffect,
  useState,
  type ReactNode
} from 'react'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { registerHiddenDocumentPreview } from '@/lib/browser/guest/browser-guest-page-retention'
import { useBrowserGuestPaintRetention } from '../host-guest/retention/browser-guest-paint-retention'
import { useAnyBrowserPageMountAdmission } from '@/store/slices/browser/pages/browser-page-mount-admission'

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

  useLayoutEffect(() => {
    if (!mounted || mountEligible || !previewPageId) {
      return
    }
    return registerHiddenDocumentPreview(previewPageId, () => setHasCommittedMount(false))
  }, [mountEligible, mounted, previewPageId])

  useLayoutEffect(() => {
    if (!retain) {
      setHasCommittedMount(false)
    } else if (mountEligible && !hasCommittedMount) {
      setHasCommittedMount(true)
    }
  }, [hasCommittedMount, mountEligible, retain])
  return mounted ? <>{children}</> : null
}
