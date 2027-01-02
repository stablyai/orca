import { useRef, useState } from 'react'
import { runWithFinally } from '@/lib/run-with-finally'

type Status =
  | 'idle'
  | 'busy'
  | { kind: 'failed' | 'stale'; revision: number; updatedAt: number | null }

export function useKimiRefresh(revision: number | undefined, updatedAt: number | null = null) {
  const running = useRef(false)
  const [status, setStatus] = useState<Status>('idle')

  async function run(mode: true | 'shared') {
    if (running.current || revision === undefined) {
      return
    }
    running.current = true
    setStatus('busy')
    await runWithFinally(
      async () => {
        const result = await window.api.kimiApi?.refresh(mode, revision)
        if (!result) {
          setStatus({ kind: 'failed', revision, updatedAt })
        } else if (result.refreshSkipped === 'stale') {
          setStatus({
            kind: 'stale',
            revision: result.preferenceRevision,
            updatedAt: result.updatedAt
          })
        } else {
          setStatus('idle')
        }
      },
      () => {
        running.current = false
      }
    ).catch(() => setStatus({ kind: 'failed', revision, updatedAt }))
  }

  const current =
    typeof status === 'object' &&
    revision !== undefined &&
    (revision < status.revision || (revision === status.revision && updatedAt === status.updatedAt))
  return {
    busy: status === 'busy',
    error: current ? status.kind : null,
    refresh: () => run(true),
    refreshShared: () => (updatedAt === null ? undefined : run('shared')),
    clear: () => setStatus('idle')
  }
}
