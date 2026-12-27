import {
  useEffect,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { DiffContent, FileContent } from './editor-panel-content-types'

function without<T>(contents: Record<string, T>, refused: (content: T) => boolean) {
  const kept = Object.entries(contents).filter(([, content]) => !refused(content))
  return kept.length === Object.keys(contents).length ? contents : Object.fromEntries(kept)
}

/**
 * Forgets what the offline WSL bridge refused once it is back, so shown tabs read again now and the
 * rest when shown. The returned count changes with it.
 */
export function useOfflineRefusedContentReload({
  fileLoadRetryAttemptsRef,
  setFileContents,
  setDiffContents
}: {
  fileLoadRetryAttemptsRef: MutableRefObject<Record<string, number>>
  setFileContents: Dispatch<SetStateAction<Record<string, FileContent>>>
  setDiffContents: Dispatch<SetStateAction<Record<string, DiffContent>>>
}): number {
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const [forgotten, setForgotten] = useState(0)
  useEffect(() => {
    if (!bridgeOffline) {
      return
    }
    // Leaving the offline state.
    return () => {
      fileLoadRetryAttemptsRef.current = {}
      setFileContents((prev) =>
        without(prev, ({ loadError }) => wslBridgeOfflineRefusal(loadError) !== null)
      )
      setDiffContents((prev) => without(prev, ({ refusedOffline }) => refusedOffline === true))
      setForgotten((count) => count + 1)
    }
  }, [bridgeOffline, fileLoadRetryAttemptsRef, setDiffContents, setFileContents])
  return forgotten
}
