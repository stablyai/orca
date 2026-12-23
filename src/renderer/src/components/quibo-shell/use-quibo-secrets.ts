import { useCallback, useEffect, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { listQuiboSecretsRpc, type QuiboSecretsAnswer } from './quibo-secrets-client'

/** Orca's own list tells nobody when the person changes a value in it. */
const APP_REFRESH_MS = 4000

export type QuiboSecretsReading = {
  /** Null while it is first read. */
  answer: QuiboSecretsAnswer | null
  /** Takes the answer of a change, so a read that began before it cannot undo it. */
  accept: (answer: QuiboSecretsAnswer) => void
  reload: () => void
  /** Reads again and keeps the old answer on screen meanwhile. */
  refresh: () => void
}

/** The names kept on one computer. Remount it for another computer, organisation or app. */
export function useQuiboSecrets(
  target: RuntimeClientTarget,
  orgName: string,
  projectId?: string
): QuiboSecretsReading {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [answer, setAnswer] = useState<QuiboSecretsAnswer | null>(null)
  const latest = useRef(0)

  const read = useCallback(async () => {
    const turn = ++latest.current
    const next = await listQuiboSecretsRpc(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      { orgName, projectId }
    )
    if (turn === latest.current) {
      setAnswer(next)
    }
  }, [environmentId, orgName, projectId])

  useEffect(() => {
    void read()
    return () => {
      latest.current += 1
    }
  }, [read])

  useEffect(() => {
    if (!projectId) {
      return
    }
    return installWindowVisibilityInterval({ run: () => void read(), intervalMs: APP_REFRESH_MS })
  }, [read, projectId])

  return {
    answer,
    accept: useCallback((next) => {
      latest.current += 1
      setAnswer(next)
    }, []),
    refresh: useCallback(() => void read(), [read]),
    reload: useCallback(() => {
      setAnswer(null)
      void read()
    }, [read])
  }
}
