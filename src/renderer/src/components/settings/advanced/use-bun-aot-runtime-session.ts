import { useEffect, useRef, useState } from 'react'
import type { BunAotRuntimeStatus } from '#shared/runtime/bun-aot-runtime-contract'

export type BunAotRuntimeApi = NonNullable<Window['api']['app']['bunAotRuntime']>

export type BunAotRuntimeSession = {
  status: BunAotRuntimeStatus | null
  setStatus: (status: BunAotRuntimeStatus) => void
  dialogOpen: boolean
  setDialogOpen: (open: boolean) => void
  dialogMode: 'enable' | 'disable'
  setDialogMode: (mode: 'enable' | 'disable') => void
  relaunching: boolean
  setRelaunching: (relaunching: boolean) => void
  /** The newest download this window started; null once it ended or was turned off. */
  installingRef: React.RefObject<symbol | null>
}

/** Follows the runtime's status; kept above the search filter so filtering the row away loses nothing. */
export function useBunAotRuntimeSession(
  runtimeApi: BunAotRuntimeApi | undefined
): BunAotRuntimeSession {
  const [status, setStatus] = useState<BunAotRuntimeStatus | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogMode, setDialogMode] = useState<'enable' | 'disable'>('enable')
  const [relaunching, setRelaunching] = useState(false)
  const installingRef = useRef<symbol | null>(null)

  useEffect(() => {
    if (!runtimeApi) {
      return
    }
    let active = true
    void runtimeApi
      .getStatus()
      .then((next) => {
        if (active) {
          setStatus(next)
        }
      })
      .catch(() => {})
    const unsubscribe = runtimeApi.onProgress((next) => {
      if (active) {
        setStatus(next)
        // A replacement core can report an interrupted download. Dismiss without cancelling,
        // unless this window has already started a new one.
        if (next.state === 'not-installed' && !next.killSwitched && !installingRef.current) {
          setDialogOpen(false)
        }
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [runtimeApi])

  return {
    status,
    setStatus,
    dialogOpen,
    setDialogOpen,
    dialogMode,
    setDialogMode,
    relaunching,
    setRelaunching,
    installingRef
  }
}
