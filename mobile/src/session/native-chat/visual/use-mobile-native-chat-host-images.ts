import { useEffect, useEffectEvent, useState } from 'react'
import {
  readHostChatImage,
  type MobileNativeChatImageSource
} from './mobile-native-chat-image-preview'

type HostImageRead = {
  controller: AbortController
  promise: Promise<string | null>
  subscribers: number
}

const pending = new WeakMap<MobileNativeChatImageSource, Map<string, HostImageRead>>()

function acquireHostImage(source: MobileNativeChatImageSource, path: string) {
  let reads = pending.get(source)
  if (!reads) {
    reads = new Map()
    pending.set(source, reads)
  }
  const current = reads.get(path)
  const read = current ?? startRead(reads, source, path)
  read.subscribers++
  return {
    promise: read.promise,
    release: () => {
      read.subscribers--
      // Effect cleanup and re-subscription can happen in the same commit.
      queueMicrotask(() => {
        if (read.subscribers === 0 && reads.get(path) === read) {
          reads.delete(path)
          read.controller.abort()
        }
      })
    }
  }
}

function startRead(
  reads: Map<string, HostImageRead>,
  source: MobileNativeChatImageSource,
  path: string
): HostImageRead {
  const controller = new AbortController()
  const promise = readHostChatImage(source, path, controller.signal)
  const read = { controller, promise, subscribers: 0 }
  reads.set(path, read)
  void promise.then(() => {
    if (reads.get(path) === read) {
      reads.delete(path)
    }
  })
  return read
}

function retainSurvivingUris(
  uris: ReadonlyMap<string, string | null>,
  activePaths: ReadonlySet<string>
): Map<string, string | null> {
  const next = new Map<string, string | null>()
  for (const [path, uri] of uris) {
    if (activePaths.has(path)) {
      next.set(path, uri)
    }
  }
  return next
}

export function useMobileNativeChatHostImages(
  source: MobileNativeChatImageSource | undefined,
  paths: readonly string[],
  keepResults = false
): ReadonlyMap<string, string | null> | undefined {
  const [read, setRead] = useState<{
    source: MobileNativeChatImageSource
    uris: Map<string, string | null>
  }>()
  const uniquePaths: string[] = []
  const seen = new Set<string>()
  for (const path of paths) {
    if (!seen.has(path)) {
      seen.add(path)
      uniquePaths.push(path)
    }
  }
  // Key by path values so fresh arrays with identical paths (e.g. typing in a room) never restart reads.
  const pathKey = uniquePaths.join('\0')
  const sameSourceUris = source !== undefined && read?.source === source ? read.uris : undefined
  const cachedUris =
    sameSourceUris === undefined
      ? undefined
      : keepResults
        ? sameSourceUris
        : retainSurvivingUris(sameSourceUris, seen)
  const readCachedUris = useEffectEvent(() => cachedUris)
  const readActivePaths = useEffectEvent(() => seen)
  useEffect(() => {
    if (!source) {
      return
    }
    const activePaths = readActivePaths()
    if (!keepResults) {
      setRead((current) => {
        if (!current || current.source !== source) {
          return current
        }
        const surviving = retainSurvivingUris(current.uris, activePaths)
        return surviving.size === current.uris.size ? current : { source, uris: surviving }
      })
    }
    if (activePaths.size === 0) {
      return
    }
    let active = true
    const releases: (() => void)[] = []
    const cached = readCachedUris()
    for (const path of activePaths) {
      if (cached?.has(path)) {
        continue
      }
      const { promise, release } = acquireHostImage(source, path)
      releases.push(release)
      void promise.then((uri) => {
        if (active) {
          setRead((current) => {
            const base =
              current?.source === source
                ? keepResults
                  ? current.uris
                  : retainSurvivingUris(current.uris, activePaths)
                : undefined
            const uris = new Map(base)
            uris.set(path, uri)
            return { source, uris }
          })
        }
      })
    }
    return () => {
      active = false
      for (const release of releases) {
        release()
      }
    }
  }, [source, pathKey, keepResults])
  return cachedUris
}
