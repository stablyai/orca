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

export function useMobileNativeChatHostImages(
  source: MobileNativeChatImageSource | undefined,
  paths: readonly string[],
  keepResults = false
): ReadonlyMap<string, string | null> | undefined {
  const [read, setRead] = useState<{
    source: MobileNativeChatImageSource
    paths: readonly string[]
    uris: Map<string, string | null>
  }>()
  const cachedUris =
    read?.source === source && (keepResults || read?.paths === paths) ? read?.uris : undefined
  const readCachedUris = useEffectEvent(() => cachedUris)
  useEffect(() => {
    if (!source || paths.length === 0) {
      return
    }
    let active = true
    const releases: (() => void)[] = []
    const cached = readCachedUris()
    for (const path of new Set(paths)) {
      if (cached?.has(path)) {
        continue
      }
      const { promise, release } = acquireHostImage(source, path)
      releases.push(release)
      void promise.then((uri) => {
        if (active) {
          setRead((current) => {
            const uris = new Map(
              current?.source === source && (keepResults || current.paths === paths)
                ? current.uris
                : undefined
            )
            uris.set(path, uri)
            return { source, paths, uris }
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
  }, [source, paths, keepResults])
  return cachedUris
}
