import { useCallback, useEffect, useRef, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const REFRESH_INTERVAL_MS = 60_000

type ApiBudgetReply<Snapshot> =
  | { ok: true; snapshot: Snapshot }
  | { ok: false; error: string }
  | undefined

/** Asks a host for its API budget; `environmentId` is null for this computer. */
export type ReadApiBudget<Snapshot> = (
  environmentId: string | null,
  params: { force: true } | undefined
) => Promise<ApiBudgetReply<Snapshot>>

// Outside the hook: React Compiler skips functions with `try`/`finally`.
async function loadApiBudget<Snapshot>(
  read: () => Promise<ApiBudgetReply<Snapshot>>,
  on: {
    isLatest: () => boolean
    loaded: (snapshot: Snapshot) => void
    failed: (error: unknown) => void
    settled: () => void
  }
): Promise<void> {
  try {
    const reply = await read()
    if (!on.isLatest()) {
      return
    }
    if (reply?.ok) {
      on.loaded(reply.snapshot)
    } else {
      on.failed(reply?.error)
    }
  } catch (error) {
    if (on.isLatest()) {
      on.failed(error)
    }
  } finally {
    if (on.isLatest()) {
      on.settled()
    }
  }
}

/** The API budget of one host, read now and every minute while the window is visible. `read` must keep its identity. */
export function useApiBudgetSnapshot<Snapshot>(
  target: RuntimeClientTarget,
  read: ReadApiBudget<Snapshot>
): {
  snapshot: Snapshot | null
  hasError: boolean
  isFetching: boolean
  refresh: (force?: boolean) => Promise<void>
} {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [hasError, setHasError] = useState(false)
  const [isFetching, setIsFetching] = useState(false)
  const latestToken = useRef(0)
  const hasSnapshot = useRef(false)
  const environmentId = target.kind === 'environment' ? target.environmentId : null

  const refresh = useCallback(
    (force = false): Promise<void> => {
      const token = ++latestToken.current
      setIsFetching(true)
      return loadApiBudget(() => read(environmentId, force ? { force: true } : undefined), {
        isLatest: () => token === latestToken.current,
        loaded: (next) => {
          hasSnapshot.current = true
          setSnapshot(next)
          setHasError(false)
        },
        failed: (error) => {
          // A stopped WSL distro (where the CLI lives) is no failure: keep the last numbers if any.
          if (!(hasSnapshot.current && isWslDistroNotRunningRefusal(error))) {
            setHasError(true)
          }
        },
        settled: () => setIsFetching(false)
      })
    },
    [environmentId, read]
  )

  useEffect(() => {
    const stop = installWindowVisibilityInterval({
      run: () => void refresh(false),
      intervalMs: REFRESH_INTERVAL_MS
    })
    return () => {
      latestToken.current += 1
      stop()
    }
  }, [refresh])

  return { snapshot, hasError, isFetching, refresh }
}
