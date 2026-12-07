import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { WorkerLifecycleHostBinding } from '../../runtime/rpc/worker-lifecycle/worker-lifecycle-grant'
import type { createWorkerLifecycleEndpoint } from '../../runtime/rpc/worker-lifecycle/worker-lifecycle-endpoint'
import { matchesProcessIncarnation } from '../../runtime/orchestration/terminal-authority/release/worker-terminal-process-liveness'
import type {
  WorkerLifecyclePtyControl,
  WorkerLifecyclePtyEvent,
  WorkerLifecyclePtyIdentity,
  WorkerLifecyclePtyLaunch,
  WorkerLifecyclePtyPlan
} from './worker-lifecycle-pty-contract'

/** The process-owner connection and this object, not its public IDs, carry custody. */
export function createWorkerLifecycleRuntimeSession(options: {
  plan: WorkerLifecyclePtyPlan
  sessionId: string
  paneKey: string
  commandForPin(event: Extract<WorkerLifecyclePtyEvent, { kind: 'ready' }>): Promise<string>
}) {
  const abort = new AbortController()
  let identity: WorkerLifecyclePtyIdentity | undefined
  let control: ((input: WorkerLifecyclePtyControl) => Promise<void>) | undefined
  let authenticated = false
  let starting = false
  let activating = false
  let active = false
  let activationStarted = false
  let closed = false
  let handling = false
  let responseAcknowledged: Promise<void> | undefined
  let queued = false
  let endpoint: ReturnType<typeof createWorkerLifecycleEndpoint> | undefined
  const custody = Promise.withResolvers<void>()
  // A provider can close before worker placement returns a terminal handle.
  void custody.promise.catch(() => {})
  const startupTimer = setTimeout(() => close(), 120_000)
  startupTimer.unref()
  const lifetime = setTimeout(() => close(), 8 * 60 * 60 * 1000)
  lifetime.unref()
  const unavailable = () => new Error('Worker lifecycle custody ended or changed identity.')
  function close() {
    if (closed) {
      return
    }
    closed = true
    active = false
    activating = false
    clearTimeout(startupTimer)
    clearTimeout(lifetime)
    endpoint?.revoke()
    abort.abort()
    custody.reject(unavailable())
    if (control && identity) {
      void control({ ...identity, action: 'revoke' }).catch(() => {})
    }
  }
  function assertAuthenticated() {
    if (closed || !authenticated || !identity || !control) {
      throw unavailable()
    }
  }
  function assertActive() {
    assertAuthenticated()
    // A native request may precede the activate RPC reply on the separate stream socket.
    if (!active && !activating) {
      throw unavailable()
    }
  }
  async function receive(event: WorkerLifecyclePtyEvent) {
    if (closed) {
      return
    }
    if (
      event.launchId !== options.plan.launchId ||
      event.sessionId !== options.sessionId ||
      !event.incarnationId ||
      (identity && event.incarnationId !== identity.incarnationId) ||
      !control
    ) {
      throw unavailable()
    }
    if (event.kind === 'closed') {
      close()
      return
    }
    if (event.kind === 'ready') {
      if (identity || starting) {
        throw unavailable()
      }
      identity = {
        launchId: event.launchId,
        sessionId: event.sessionId,
        incarnationId: event.incarnationId
      }
      starting = true
      const command = await options.commandForPin(event)
      if (closed) {
        throw unavailable()
      }
      await control({ ...identity, action: 'start', command })
      return
    }
    if (!identity || !starting) {
      throw unavailable()
    }
    if (event.kind === 'authenticated') {
      if (authenticated) {
        throw unavailable()
      }
      authenticated = true
      custody.resolve()
      return
    }
    assertActive()
    if (handling && responseAcknowledged && !queued) {
      queued = true
      try {
        await responseAcknowledged
      } finally {
        queued = false
      }
      assertActive()
    }
    if (!endpoint || handling) {
      throw unavailable()
    }
    handling = true
    try {
      const result = await endpoint.handle(event.request, abort.signal)
      if (!closed) {
        const acknowledged = Promise.withResolvers<void>()
        responseAcknowledged = acknowledged.promise
        try {
          await control({ ...identity, action: 'response', id: event.request.id, result })
        } catch (error) {
          close()
          throw error
        } finally {
          handling = false
          responseAcknowledged = undefined
          acknowledged.resolve()
        }
      }
    } finally {
      handling = false
    }
  }
  const launch: WorkerLifecyclePtyLaunch = {
    plan: options.plan,
    attach(send) {
      if (closed || control) {
        throw unavailable()
      }
      control = send
    },
    onEvent(event) {
      void receive(event).catch(close)
    },
    onClosed: close
  }
  return {
    launch,
    close,
    async activate(runtime: OrcaRuntimeService, binding: WorkerLifecycleHostBinding) {
      if (activationStarted) {
        close()
        throw unavailable()
      }
      activationStarted = true
      try {
        await custody.promise
        assertAuthenticated()
        const authority = runtime.getOrchestrationDispatchAuthority(binding.terminalHandle)
        if (
          !identity ||
          endpoint ||
          authority?.ptyId !== identity.sessionId ||
          authority.paneKey !== options.paneKey ||
          binding.paneKey !== options.paneKey ||
          !matchesProcessIncarnation(
            identity.sessionId,
            identity.incarnationId,
            binding.processIncarnation
          )
        ) {
          throw unavailable()
        }
        const { createWorkerLifecycleEndpoint } =
          await import('../../runtime/rpc/worker-lifecycle/worker-lifecycle-endpoint')
        endpoint = createWorkerLifecycleEndpoint(runtime, binding, {
          assertAuthenticated,
          assertActive
        })
        activating = true
        await control!({ ...identity, action: 'activate' })
        assertAuthenticated()
        active = true
        activating = false
        clearTimeout(startupTimer)
      } catch (error) {
        close()
        throw error
      }
    }
  }
}
