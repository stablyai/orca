import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  findPage,
  mirrorWorkspaceFromActivePage
} from '@/store/slices/browser/pages/browser-page-records'
import {
  BROWSER_POPOUT_FORWARDED_ACTIONS,
  type BrowserPopoutSnapshot
} from '../../../../../shared/browser/popout/browser-page-popout'

/**
 * Seeds or refreshes the popout's disposable store. Once the page is mounted here its navigation
 * state is authoritative: a snapshot still in flight must not navigate it back to an older URL.
 */
export function applyBrowserPopoutSnapshot(snapshot: BrowserPopoutSnapshot): void {
  useAppStore.setState((state) => {
    const previous = findPage(state.browserPagesByWorkspace, snapshot.pageId)
    const page = previous
      ? {
          ...snapshot.page,
          url: previous.url,
          title: previous.title,
          loading: previous.loading,
          faviconUrl: previous.faviconUrl,
          canGoBack: previous.canGoBack,
          canGoForward: previous.canGoForward,
          loadError: previous.loadError
        }
      : snapshot.page
    const workspace = mirrorWorkspaceFromActivePage(snapshot.workspace, [page])
    return {
      browserPagesByWorkspace: { [workspace.id]: [page] },
      browserTabsByWorktree: { [workspace.worktreeId]: [workspace] },
      browserAnnotationsByPageId: { [snapshot.pageId]: snapshot.annotations },
      browserCertificateFailuresByPageId: snapshot.certificateFailure
        ? { [snapshot.pageId]: snapshot.certificateFailure }
        : {}
    }
  })
}

/** Every page-scoped write also reaches the main renderer, which owns and persists browser state. */
export function installBrowserPopoutIntentForwarding(): void {
  const api = window.api.browserPopout
  if (!api) {
    return
  }
  const state = useAppStore.getState()
  const forwarding: Record<string, unknown> = {}
  for (const action of BROWSER_POPOUT_FORWARDED_ACTIONS) {
    const original = state[action]
    forwarding[action] = (...args: unknown[]): unknown => {
      // oxlint-disable-next-line anti-slop/no-reflect-apply -- forwarded actions share one wrapper; their signatures are listed in BROWSER_POPOUT_FORWARDED_ACTIONS.
      const result = Reflect.apply(original, state, args)
      void api.sendIntent({ action, args }).catch(() => undefined)
      return result
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each key is a forwarded store action and its wrapper keeps that action's signature.
  useAppStore.setState(forwarding as Partial<AppState>)
}
