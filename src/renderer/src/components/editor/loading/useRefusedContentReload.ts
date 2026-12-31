import {
  useEffect,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { subscribeWslDistroRunning } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import {
  wslBridgeOfflineRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { DiffContent, FileContent } from './editor-panel-content-types'

function without<T>(contents: Record<string, T>, refused: (content: T) => boolean) {
  const kept = Object.entries(contents).filter(([, content]) => !refused(content))
  return kept.length === Object.keys(contents).length ? contents : Object.fromEntries(kept)
}

/**
 * Forgets what the offline WSL bridge or a stopped distro refused once that is over, so shown tabs
 * read again now and the rest when shown. The returned count changes with it.
 */
export function useRefusedContentReload({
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
  useEffect(
    () =>
      subscribeWslDistroRunning((distro) => {
        // Null: the backend restarted and lost its wait, so any refused read asks again.
        const over = (refusedBy: string | null | undefined): boolean =>
          !!refusedBy && (distro === null || refusedBy === distro)
        setFileContents((prev) =>
          without(prev, ({ loadError }) => over(wslNotRunningRefusalDistro(loadError)))
        )
        setDiffContents((prev) =>
          without(prev, ({ refusedByStoppedDistro }) => over(refusedByStoppedDistro))
        )
        setForgotten((count) => count + 1)
      }),
    [setDiffContents, setFileContents]
  )
  return forgotten
}
