import type { WorkerLifecyclePtyLaunch } from '../../../pty/worker-lifecycle/worker-lifecycle-pty-contract'
import {
  parseWorkerLifecycleControl,
  parseWorkerLifecycleEvent,
  parseWorkerLifecyclePlan
} from '../../protocol/daemon-worker-lifecycle-protocol'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'

export async function retireExhaustedWorkerLifecycleDaemon(
  client: DaemonClient,
  identity: ReturnType<DaemonClient['getDaemonIdentity']>,
  error: unknown
): Promise<boolean> {
  const current = client.getDaemonIdentity()
  if (
    !(error instanceof Error) ||
    error.message !== 'worker_lifecycle_launch_capacity_exhausted' ||
    !identity?.launchNonce ||
    !current ||
    !client.isConnected() ||
    !sameEndpointIdentity(current, identity)
  ) {
    return false
  }
  // Existing daemon admission refuses retirement with any session, other client, or in-flight spawn.
  const result = await client
    .request<{ retiring: boolean }>('shutdownIfIdle', undefined)
    .catch(() => ({ retiring: false }))
  return result.retiring
}

export function bindDaemonWorkerLifecycle(
  client: DaemonClient,
  sessionId: string,
  launch: WorkerLifecyclePtyLaunch,
  signal?: AbortSignal
) {
  const plan = parseWorkerLifecyclePlan(launch.plan)
  if (
    process.platform !== 'darwin' ||
    !client.isConnected() ||
    client.getDaemonIdentity()?.workerLifecycle !== true ||
    client.getDaemonIdentity()?.workerLifecycleNodePty !== true ||
    signal?.aborted
  ) {
    launch.onClosed()
    throw new Error('worker_lifecycle_unavailable')
  }
  let closed = false
  let incarnationId: string | undefined
  let removeEvent = (): void => {}
  let removeRetirement = (): void => {}
  const close = (): void => {
    if (closed) {
      return
    }
    closed = true
    removeEvent()
    removeRetirement()
    signal?.removeEventListener('abort', close)
    if (client.isConnected()) {
      const pending = incarnationId
        ? client.request('workerLifecycleControl', {
            launchId: plan.launchId,
            sessionId,
            incarnationId,
            action: 'revoke'
          })
        : client.request('cancelCreateOrAttach', { sessionId })
      void pending.catch(() => {})
    }
    try {
      launch.onClosed()
    } catch {}
  }
  const confirm = (value: string | undefined): void => {
    if (closed || !value || (incarnationId && incarnationId !== value)) {
      close()
      throw new Error('worker_lifecycle_identity_changed')
    }
    incarnationId = value
  }
  removeRetirement = client.onConnectionRetired(close)
  removeEvent = client.onEvent((value) => {
    if (
      !value ||
      typeof value !== 'object' ||
      !('event' in value) ||
      value.event !== 'workerLifecycle'
    ) {
      return
    }
    try {
      if (!('payload' in value) || !('sessionId' in value)) {
        throw new Error('Invalid lifecycle event')
      }
      const event = parseWorkerLifecycleEvent(value.payload)
      if (event.sessionId !== value.sessionId) {
        throw new Error('Invalid lifecycle session')
      }
      if (event.launchId !== plan.launchId || event.sessionId !== sessionId) {
        return
      }
      confirm(event.incarnationId)
      launch.onEvent(event)
      if (event.kind === 'closed') {
        close()
      }
    } catch {
      close()
    }
  })
  signal?.addEventListener('abort', close, { once: true })
  try {
    launch.attach(async (input) => {
      const control = parseWorkerLifecycleControl(input)
      if (
        closed ||
        control.launchId !== plan.launchId ||
        control.sessionId !== sessionId ||
        control.incarnationId !== incarnationId ||
        !client.isConnected()
      ) {
        throw new Error('worker_lifecycle_unavailable')
      }
      try {
        await client.request('workerLifecycleControl', control, 15_000)
        if (control.action === 'revoke') {
          close()
        }
      } catch (error) {
        close()
        throw error
      }
    })
  } catch (error) {
    close()
    throw error
  }
  return { plan, close, confirm }
}
