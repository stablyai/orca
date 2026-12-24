import { Suspense, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { createSharedChunkLoad } from '@/app-shell/startup/shared-chunk-load'
import {
  closePluginUpdateReviewDialog,
  usePluginUpdateReviewDialogStore
} from '@/store/plugins/updates/plugin-update-review-dialog'
import {
  pluginUpdateReviewNoticesKey,
  resolvePluginUpdateReviews,
  usePluginUpdateReviewNoticesStore
} from '@/store/plugins/updates/plugin-update-review-toast'
import type { PluginListEntry } from '../list/plugin-list-entries'
import type { PluginUpdateReviewToast } from '../review/PluginUpdateReviewToast'
import type { PluginGitUpdateReview } from '../../../../../shared/plugins/installation/plugin-git-update-review'

// Why load before issuing: the toaster sizes a toast from its first render, and a Suspense fallback
// measures 0px, which drops the hovered card below its anchor and makes it jump.
const requestPluginUpdateReviewToast = createSharedChunkLoad(
  () =>
    import('../review/PluginUpdateReviewToast').then((module) => ({
      default: module.PluginUpdateReviewToast
    })),
  'plugin-update-review-toast'
)
const PluginUpdateAllDialog = lazy(() =>
  import('./PluginUpdateAllDialog').then((module) => ({
    default: module.PluginUpdateAllDialog
  }))
)
const PluginGitUpdateReviewDialog = lazy(() =>
  import('./PluginGitUpdateReviewDialog').then((module) => ({
    default: module.PluginGitUpdateReviewDialog
  }))
)

async function loadPluginUpdateReviewData(
  pluginKeys: readonly string[]
): Promise<{ entries: PluginListEntry[]; orcaVersion: string | null }> {
  const [{ pluginListEntryFromInstalled }, plugins, orcaVersion] = await Promise.all([
    import('../list/plugin-list-entries'),
    window.api.plugins.list(),
    import('../state/use-plugin-page-navigation')
      .then(({ readOrcaVersion }) => readOrcaVersion())
      .catch(() => null)
  ])
  const wanted = new Set(pluginKeys)
  return {
    entries: plugins
      .filter((plugin) => wanted.has(plugin.pluginKey))
      .map((plugin) => pluginListEntryFromInstalled(plugin)),
    orcaVersion
  }
}

const TOAST_ID = 'plugin-update-review'

/** One toast for every held update main reported, however many arrive. */
function useHeldUpdateToast(): void {
  const notices = usePluginUpdateReviewNoticesStore((state) => state.notices)
  useEffect(() => {
    if (notices.length === 0) {
      toast.dismiss(TOAST_ID)
      return
    }
    let current = true
    let ReviewToast: typeof PluginUpdateReviewToast | null = null
    // Why shown again on resize: sonner measures a toast only when it is shown, and a stale height
    // drops the hovered card under the window edge and overlaps the toasts stacked behind it.
    // Why current: a resize from an older render must not bring back the notices it showed.
    const show = (): void => {
      const Toast = ReviewToast
      if (!current || !Toast) {
        return
      }
      toast.custom(
        () => (
          <Toast
            key={pluginUpdateReviewNoticesKey(notices)}
            notices={notices}
            onResolved={resolvePluginUpdateReviews}
            onResize={show}
          />
        ),
        {
          id: TOAST_ID,
          duration: Infinity,
          closeButton: false,
          unstyled: true,
          // Why: a swipe or Escape dismisses it too, and those notices are then handled.
          onDismiss: () => resolvePluginUpdateReviews(notices)
        }
      )
    }
    const request = requestPluginUpdateReviewToast()
    void request.loaded
      .then(({ default: loaded }) => {
        ReviewToast = loaded
        show()
      })
      .catch((error: unknown) => {
        console.warn('[plugins] update review toast failed to load:', error)
      })
      .finally(request.release)
    return () => {
      current = false
      // Why: once nobody waits for the toast, a failing load may not reload the window.
      request.release()
    }
  }, [notices])
  // Why: the toast's tree must not outlive this host.
  useEffect(() => () => void toast.dismiss(TOAST_ID), [])
}

/**
 * Held plugin updates outside Settings: the toast, and the review its "Details" opens over
 * whatever the user is doing.
 */
export function PluginUpdateReviewHost(): React.JSX.Element | null {
  useHeldUpdateToast()
  const request = usePluginUpdateReviewDialogStore((state) => state.request)
  const [loaded, setLoaded] = useState<{
    id: number
    entries: PluginListEntry[]
    orcaVersion: string | null
  } | null>(null)
  const [gitReviews, setGitReviews] = useState<PluginGitUpdateReview[]>([])
  useEffect(
    () =>
      window.api.plugins.onGitUpdateReview?.((review) =>
        setGitReviews((current) =>
          current.some((item) => item.reviewId === review.reviewId) ? current : [...current, review]
        )
      ),
    []
  )
  useEffect(() => {
    if (!request) {
      return
    }
    let stale = false
    void loadPluginUpdateReviewData(request.pluginKeys)
      .then(({ entries, orcaVersion }) => {
        if (stale) {
          return
        }
        // Why close when empty: the plugins were removed since the toast, so nothing is left to review.
        if (entries.length === 0) {
          closePluginUpdateReviewDialog()
          return
        }
        setLoaded({ id: request.id, entries, orcaVersion })
      })
      .catch((cause: unknown) => {
        console.warn('[plugins] update review list failed:', cause)
        if (!stale) {
          closePluginUpdateReviewDialog()
        }
      })
    return () => {
      stale = true
    }
  }, [request])
  const gitReview = gitReviews[0]
  if (!request && gitReview) {
    return (
      <Suspense fallback={null}>
        <PluginGitUpdateReviewDialog
          key={gitReview.reviewId}
          review={gitReview}
          onClose={() =>
            setGitReviews((current) =>
              current.filter((item) => item.reviewId !== gitReview.reviewId)
            )
          }
        />
      </Suspense>
    )
  }
  if (!request || loaded?.id !== request.id) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <PluginUpdateAllDialog
        key={request.id}
        open
        entries={loaded.entries}
        orcaVersion={loaded.orcaVersion}
        onClose={closePluginUpdateReviewDialog}
        // Why nothing to reload: main's install events refresh what the rest of Orca shows.
        onUpdated={async () => undefined}
      />
    </Suspense>
  )
}
