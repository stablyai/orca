// What the link cards' shared cache knows of several pull requests, and since when. Asks for nothing.
import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import { githubPeekTarget } from './NativeChatGitHubLinkPeek'
import {
  gitHubLinkPreviewAnsweredAt,
  githubLinkPreviewKey,
  readGitHubLinkPreviewByKey,
  routedGitHubLinkPreviewKey,
  subscribeGitHubLinkPreview
} from './native-chat-github-link-preview'
import { createGitHubPreviewRouteStore } from './native-chat-github-route-store'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'

export type GitHubLinkPeekPrRead = { state: GitHubWorkItem['state']; at: number }

type PreviewKey = { read: () => string; subscribe: (listener: () => void) => () => void }

/** The card's cache key, which a routed link changes as its route resolves. */
function previewKey(
  { source, link }: NonNullable<ReturnType<typeof githubPeekTarget>>,
  repos: readonly Repo[]
): PreviewKey {
  if (source.kind === 'repo') {
    const key = githubLinkPreviewKey(source.repo, link)
    return { read: () => key, subscribe: (listener) => subscribeGitHubLinkPreview(key, listener) }
  }
  const { authorityKey, routing } = source
  const route = createGitHubPreviewRouteStore(repos, authorityKey, link, routing)
  const read = (): string => routedGitHubLinkPreviewKey(authorityKey, link, route.read())
  return {
    read,
    subscribe: (listener) => {
      let stop = subscribeGitHubLinkPreview(read(), listener)
      const stopRoute = route.subscribe(() => {
        stop()
        stop = subscribeGitHubLinkPreview(read(), listener)
        listener()
      })
      return () => {
        stopRoute()
        stop()
      }
    }
  }
}

function readPr(key: string): GitHubLinkPeekPrRead | null {
  const item = readGitHubLinkPreviewByKey(key)
  const at = gitHubLinkPreviewAnsweredAt(key)
  return item?.type === 'pr' && at !== null ? { state: item.state, at } : null
}

/** In the order of `hrefs`; undefined for one no card has read. */
export function useGitHubLinkPeekPrReads(
  hrefs: readonly string[]
): readonly (GitHubLinkPeekPrRead | undefined)[] {
  const peek = useContext(NativeChatLinkPeekContext)
  const repos = useAppStoreKey('repos')
  const keys = useMemo(
    () =>
      hrefs.map((href) => {
        const target = githubPeekTarget(peek, href)
        return target ? previewKey(target, repos) : null
      }),
    [hrefs, peek, repos]
  )
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = keys.map((key) => key?.subscribe(listener))
      return () => stops.forEach((stop) => stop?.())
    },
    [keys]
  )
  // A string, so an unchanged read is the same snapshot.
  const snapshot = useSyncExternalStore(subscribe, () =>
    JSON.stringify(keys.map((key) => (key ? readPr(key.read()) : null)))
  )
  return useMemo(() => {
    const reads: (GitHubLinkPeekPrRead | null)[] = JSON.parse(snapshot)
    return reads.map((read) => read ?? undefined)
  }, [snapshot])
}
