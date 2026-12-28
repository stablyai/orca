import { useEffect, useRef, useState } from 'react'
import { Platform, type HostInstance } from 'react-native'
import {
  readHostChatImage,
  type MobileNativeChatImageSource
} from '../../session/native-chat/visual/mobile-native-chat-image-preview'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

export type BotItemCommentImageRetryRequest = {
  path: string
  token: number
}

type HostImageState = {
  client: RpcClient | null
  worktreeId: string
  retryToken: number
  uris: Record<string, string | null>
}

function pruneUris(
  uris: Record<string, string | null>,
  retained: ReadonlySet<string>
): Record<string, string | null> {
  let pruned: Record<string, string | null> | null = null
  for (const path of Object.keys(uris)) {
    if (!retained.has(path)) {
      if (!pruned) {
        pruned = { ...uris }
      }
      delete pruned[path]
    }
  }
  return pruned ?? uris
}

const WEB_VISIBILITY_MARGIN = '128px 0px'
type ScrollMarginObserverInit = IntersectionObserverInit & { scrollMargin?: string }

/** Tracks viewport intersection on web so what is offscreen, such as a comment's images, skips its reads. */
export function useWebCommentImageGridVisible(
  node: HostInstance | null,
  margin = WEB_VISIBILITY_MARGIN
): boolean {
  const canObserve =
    Platform.OS === 'web' &&
    typeof IntersectionObserver === 'function' &&
    typeof Element !== 'undefined'
  const observable = canObserve && node instanceof Element ? node : null
  const [observed, setObserved] = useState<{ node: Element; visible: boolean } | null>(null)
  useEffect(() => {
    if (!observable) {
      return
    }
    // scrollMargin grows nested scroll-container clip rects (such as MobileNativeChatPageList).
    const options: ScrollMarginObserverInit = {
      rootMargin: margin,
      scrollMargin: margin
    }
    const observer = new IntersectionObserver((entries) => {
      const latest = entries.at(-1)
      if (latest) {
        setObserved({ node: observable, visible: latest.isIntersecting })
      }
    }, options)
    observer.observe(observable)
    return () => observer.disconnect()
  }, [observable, margin])
  if (!canObserve) {
    return true
  }
  return observable !== null && observed?.node === observable ? observed.visible : false
}

/** Reads only currently retained image paths from the host, releasing base64 URIs when hidden or swapped. */
export function useBotItemCommentHostImages(
  source: MobileNativeChatImageSource | null,
  retainedPaths: readonly string[],
  viewerRetryPaths: readonly string[],
  viewing: number | null,
  retry?: BotItemCommentImageRetryRequest | null
): Record<string, string | null> {
  const client = source?.client ?? null
  const worktreeId = source?.worktreeId ?? ''
  const [state, setState] = useState<HostImageState>({
    client,
    worktreeId,
    retryToken: retry?.token ?? 0,
    uris: {}
  })
  const retainedSet = new Set(retainedPaths)
  const retainedKey = Array.from(retainedSet).join('\0')
  const viewerRetryKey = viewerRetryPaths.join('\0')
  const retryPath = retry?.path ?? ''
  const retryToken = retry?.token ?? 0

  const sourceChanged = state.client !== client || state.worktreeId !== worktreeId
  let currentUris: Record<string, string | null>
  if (sourceChanged) {
    currentUris = {}
    setState({ client, worktreeId, retryToken, uris: currentUris })
  } else {
    const pruned = pruneUris(state.uris, retainedSet)
    const retryPending = retry !== null && retry !== undefined && retry.token !== state.retryToken
    if (retryPending) {
      if (Object.hasOwn(pruned, retry.path)) {
        const next = { ...pruned }
        delete next[retry.path]
        currentUris = next
      } else {
        currentUris = pruned
      }
      setState({ client, worktreeId, retryToken: retry.token, uris: currentUris })
    } else {
      currentUris = pruned
      if (pruned !== state.uris) {
        setState({ client, worktreeId, retryToken: state.retryToken, uris: pruned })
      }
    }
  }

  const inFlight = useRef(new Map<string, AbortController>())
  const loaded = useRef(new Set<string>())
  const failed = useRef(new Set<string>())
  const lastSource = useRef<{ client: RpcClient | null; worktreeId: string }>({
    client,
    worktreeId
  })
  const lastViewing = useRef<number | null>(viewing)
  const lastRetryToken = useRef<number>(retryToken)

  useEffect(() => {
    const activeInFlight = inFlight.current
    const activeLoaded = loaded.current
    const activeFailed = failed.current
    return () => {
      for (const controller of activeInFlight.values()) {
        controller.abort()
      }
      activeInFlight.clear()
      activeLoaded.clear()
      activeFailed.clear()
    }
  }, [])

  useEffect(() => {
    const activeInFlight = inFlight.current
    const activeLoaded = loaded.current
    const activeFailed = failed.current
    const activePaths = retainedKey ? retainedKey.split('\0') : []
    const activeSet = new Set(activePaths)

    if (lastSource.current.client !== client || lastSource.current.worktreeId !== worktreeId) {
      for (const controller of activeInFlight.values()) {
        controller.abort()
      }
      activeInFlight.clear()
      activeLoaded.clear()
      activeFailed.clear()
      lastSource.current = { client, worktreeId }
      lastRetryToken.current = retryToken
    } else {
      for (const [path, controller] of activeInFlight) {
        if (!activeSet.has(path)) {
          controller.abort()
          activeInFlight.delete(path)
        }
      }
      for (const path of activeLoaded) {
        if (!activeSet.has(path)) {
          activeLoaded.delete(path)
        }
      }
      for (const path of activeFailed) {
        if (!activeSet.has(path)) {
          activeFailed.delete(path)
        }
      }
    }

    if (lastViewing.current !== viewing) {
      lastViewing.current = viewing
      if (viewing !== null && viewerRetryKey) {
        for (const path of viewerRetryKey.split('\0')) {
          activeFailed.delete(path)
        }
      }
    }

    if (retryPath && retryToken !== lastRetryToken.current) {
      lastRetryToken.current = retryToken
      activeFailed.delete(retryPath)
    }

    if (!client) {
      return
    }
    const readSource: MobileNativeChatImageSource = { client, worktreeId }
    for (const path of activePaths) {
      if (activeLoaded.has(path) || activeInFlight.has(path) || activeFailed.has(path)) {
        continue
      }
      const controller = new AbortController()
      activeInFlight.set(path, controller)
      void readHostChatImage(readSource, path, controller.signal)
        .catch(() => null)
        .then((uri) => {
          if (controller.signal.aborted) {
            return
          }
          if (uri !== null) {
            activeLoaded.add(path)
          } else {
            activeFailed.add(path)
          }
          setState((current) =>
            current.client === client && current.worktreeId === worktreeId
              ? { ...current, uris: { ...current.uris, [path]: uri } }
              : current
          )
        })
        .finally(() => {
          if (activeInFlight.get(path) === controller) {
            activeInFlight.delete(path)
          }
        })
    }
  }, [client, worktreeId, retainedKey, viewing, viewerRetryKey, retryPath, retryToken])

  return currentUris
}
