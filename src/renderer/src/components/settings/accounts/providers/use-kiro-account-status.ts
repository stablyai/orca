import { useEffect, useState } from 'react'
import type { KiroAccountStatus } from '#shared/agent-accounts/kiro-account-status'
import { errorMessage } from '#shared/errors/error-message'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'

export type KiroAccountRead =
  | { kind: 'read'; status: KiroAccountStatus }
  | { kind: 'outdated' }
  | { kind: 'failed'; message: string }

/** The Kiro CLI sign-in on one host; `read` is null until the first answer. */
export function useKiroAccountStatus(environmentId: string | null): {
  read: KiroAccountRead | null
  loading: boolean
  refresh: () => void
} {
  const [read, setRead] = useState<KiroAccountRead | null>(null)
  const [request, setRequest] = useState(0)
  const [settled, setSettled] = useState(-1)

  useEffect(() => {
    const controller = new AbortController()
    const settle = (next: KiroAccountRead): void => {
      if (!controller.signal.aborted) {
        setRead(next)
        setSettled(request)
      }
    }
    callRuntimeRpc(
      runtimeTargetForOwnerEnvironment(environmentId),
      'accounts.kiroStatus',
      undefined,
      // A miss can wait on a shell capture, and whoami itself waits up to 15s.
      { signal: controller.signal, abortableLocal: true, responseTimeoutMs: 60_000 }
    ).then(
      (status) => settle({ kind: 'read', status }),
      (error: unknown) =>
        settle(
          hasRuntimeRpcErrorCode(error, 'method_not_found')
            ? { kind: 'outdated' }
            : { kind: 'failed', message: errorMessage(error) }
        )
    )
    return () => controller.abort()
  }, [environmentId, request])

  return {
    read,
    loading: settled !== request,
    refresh: () => setRequest((previous) => previous + 1)
  }
}
