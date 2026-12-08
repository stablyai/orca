import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { scanSpaceReclaimOnHost, type SpaceReclaimHostScan } from './space-reclaim-client'

type ScanState = { hostId: ExecutionHostId; scanning: boolean; scan: SpaceReclaimHostScan | null }

/** One host's reclaim scan, started when the host or idle window changes; rescans on demand. */
export function useSpaceReclaimScan(
  hostId: ExecutionHostId | null,
  idleDays: number
): {
  scanning: boolean
  scan: SpaceReclaimHostScan | null
  rescan: () => void
  dropCandidate: (id: string) => void
} {
  const [state, setState] = useState<ScanState | null>(null)
  const generation = useRef(0)

  const rescan = useCallback(() => {
    if (!hostId) {
      return
    }
    const run = ++generation.current
    setState((current) => ({
      hostId,
      scanning: true,
      scan: current?.hostId === hostId ? current.scan : null
    }))
    void scanSpaceReclaimOnHost(hostId, idleDays).then((scan) => {
      if (run === generation.current) {
        setState({ hostId, scanning: false, scan })
      }
    })
  }, [hostId, idleDays])

  useEffect(() => {
    rescan()
  }, [rescan])

  const dropCandidate = useCallback((id: string) => {
    setState((current) =>
      current?.scan?.kind === 'ok'
        ? {
            ...current,
            scan: {
              kind: 'ok',
              result: {
                ...current.scan.result,
                candidates: current.scan.result.candidates.filter((c) => c.id !== id)
              }
            }
          }
        : current
    )
  }, [])

  const current = state?.hostId === hostId ? state : null
  return {
    scanning: current?.scanning ?? false,
    scan: current?.scan ?? null,
    rescan,
    dropCandidate
  }
}
