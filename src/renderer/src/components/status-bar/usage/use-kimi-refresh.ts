import { useRef, useState } from 'react'
import { runWithFinally } from '@/lib/run-with-finally'

type Status = 'idle' | 'busy' | 'stale' | { revision: number; updatedAt: number | null }

export function useKimiRefresh(revision: number | undefined, updatedAt: number | null = null) {
  const running = useRef(false)
  const [status, setStatus] = useState<Status>('idle')

  async function refresh() {
    if (running.current || revision === undefined) {
      return
    }
    running.current = true
    setStatus('busy')
    await runWithFinally(
      async () => {
        const result = await window.api.kimiApi?.refresh(true, revision)
        setStatus(
          !result ? { revision, updatedAt } : result.refreshSkipped === 'stale' ? 'stale' : 'idle'
        )
      },
      () => {
        running.current = false
      }
    ).catch(() => setStatus({ revision, updatedAt }))
  }

  return {
    busy: status === 'busy',
    error:
      status === 'stale'
        ? status
        : typeof status === 'object' &&
            status.revision === revision &&
            status.updatedAt === updatedAt
          ? ('failed' as const)
          : null,
    refresh,
    clear: () => setStatus('idle')
  }
}
