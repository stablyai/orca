import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'

export const NativeChatDiffCardBody = lazyWithPreload(() => import('./NativeChatDiffCardBody'), {
  reloadKey: 'native-chat-diff-card-body',
  // Contain stale/offline chunk failures inside the card's plain-diff fallback instead of reloading an active chat.
  canRecover: () => false
})

/** Preloads the diff card chunk and warms its grammar on pointer/focus intent without bundling @pierre/diffs eagerly. */
export function warmNativeChatDiffCard(path: string): void {
  NativeChatDiffCardBody.preload()
  void import('./native-chat-diff-worker-pool')
    .then(({ warmNativeChatDiffHighlighter }) => warmNativeChatDiffHighlighter(path))
    .catch(() => undefined)
}
