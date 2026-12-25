import { afterHoverRest } from '@/lib/hover-prefetch-rest'
import { useAppStore } from '@/store/index'
import {
  loadGitHubLinkPreview,
  loadRoutedGitHubLinkPreview
} from './native-chat-github-link-preview'
import { createGitHubPreviewRouteStore } from './native-chat-github-route-store'
import { githubPeekTarget } from './NativeChatGitHubLinkPeek'
import type { NativeChatLinkPeek } from './native-chat-link-peek-context'

const speculative = { speculative: true }

/** Loads a GitHub card into the shared preview cache before it opens, when its host has room to
 *  spare. The returned cancel stops a pointer that only passes from asking at all. */
export function prefetchGitHubLinkPeek(
  peek: NativeChatLinkPeek,
  href: string | undefined,
  routing?: 'known'
): () => void {
  const target = href ? githubPeekTarget(peek, href) : null
  if (!target) {
    return () => {}
  }
  const { source, link } = target
  return afterHoverRest(() => {
    const load =
      source.kind === 'repo'
        ? loadGitHubLinkPreview(source.repo, link, speculative)
        : loadRoutedGitHubLinkPreview(
            source.authorityKey,
            link,
            routing &&
              createGitHubPreviewRouteStore(
                useAppStore.getState().repos,
                source.authorityKey,
                link,
                routing
              ),
            speculative
          )
    // The card asks again when it opens, and shows any failure.
    load.catch(() => null)
  })
}
