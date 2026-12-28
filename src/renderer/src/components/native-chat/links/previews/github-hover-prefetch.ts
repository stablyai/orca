import { PrioritySemaphore } from '../../../../../../shared/concurrency/priority-semaphore'
import { useAppStore } from '@/store/index'
import {
  loadGitHubLinkPreview,
  loadRoutedGitHubLinkPreview
} from './native-chat-github-link-preview'
import { createGitHubPreviewRouteStore } from './native-chat-github-route-store'
import { githubPeekTarget } from './NativeChatGitHubLinkPeek'
import type { NativeChatLinkPeek } from './native-chat-link-peek-context'

// A pointer sweeping a list of links starts at most two lookups; an opened card never waits for one.
const slots = new PrioritySemaphore(2)

/** Loads a GitHub card into the shared preview cache before it opens. The returned cancel drops a
 *  lookup still waiting its turn; one already sent finishes, so a return visit finds its answer. */
export function prefetchGitHubLinkPeek(
  peek: NativeChatLinkPeek,
  href: string | undefined,
  routing?: 'known'
): () => void {
  const target = href ? githubPeekTarget(peek, href) : null
  if (!target) {
    return () => {}
  }
  const { source } = target
  const controller = new AbortController()
  const link = { ...target.link, prefetch: controller.signal }
  void slots.acquire(0, controller.signal).then(
    async (release) => {
      try {
        if (controller.signal.aborted) {
          return
        }
        await (source.kind === 'repo'
          ? loadGitHubLinkPreview(source.repo, link)
          : loadRoutedGitHubLinkPreview(
              source.authorityKey,
              link,
              routing &&
                createGitHubPreviewRouteStore(
                  useAppStore.getState().repos,
                  source.authorityKey,
                  link,
                  routing
                )
            ))
      } catch {
        // The card asks again when it opens, and shows any failure.
      } finally {
        release()
      }
    },
    () => {}
  )
  return () => controller.abort()
}
