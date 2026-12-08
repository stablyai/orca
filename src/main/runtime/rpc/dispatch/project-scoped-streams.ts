// Streams a project-scoped pairing opens: they carry only its shared projects' events and end once
// the project stops being shared (project-scoped-call-admission.ts).
import { randomUUID } from 'node:crypto'
import type { RpcStreamingMethod } from '../core'
import type { ProjectScope } from '../callers/rpc-caller-scope'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'

export const PROJECT_SCOPE_REFUSAL = 'not_shared'

/** Still shared right now: the pairing's row re-read, so a revoke or narrowing ends a stream. */
function stillShared(projects: ProjectScope, repoId: string): boolean {
  const current = projects.current()
  return current === null || current.includes(repoId)
}

/** A stream that ends, without emitting, the moment its project stops being shared. */
export function endedWhenUnshared(
  method: RpcStreamingMethod,
  projects: ProjectScope,
  repoId: string
): RpcStreamingMethod {
  return {
    ...method,
    handler: (params, context, emit) => {
      const ended = new AbortController()
      const signals = context.signal ? [context.signal, ended.signal] : [ended.signal]
      return method.handler(params, { ...context, signal: AbortSignal.any(signals) }, (event) => {
        if (ended.signal.aborted) {
          return
        }
        if (!stillShared(projects, repoId)) {
          ended.abort(new Error(PROJECT_SCOPE_REFUSAL))
          emit({ type: 'end' })
          return
        }
        emit(event)
      })
    }
  }
}

/** The one repo a client event is about, '*' for a bare "re-read the list" notice, or null for an
 *  event a project-scoped pairing never receives. */
function sharedEventRepo(event: RuntimeClientEvent): string | null {
  if (event.type === 'reposChanged') {
    return '*'
  }
  return event.type === 'gitStatusChanged' ||
    event.type === 'worktreesChanged' ||
    event.type === 'pullRequestChanged'
    ? event.repoId
    : null
}

/** `runtime.clientEvents.subscribe` for a project-scoped pairing: an empty snapshot, then only the
 *  shared projects' change notices. No terminal, chat, browser, SSH, settings or bot event. */
export function sharedClientEvents(
  method: RpcStreamingMethod,
  projects: ProjectScope
): RpcStreamingMethod {
  return {
    ...method,
    handler: async (_params, context, emit) => {
      const { runtime, connectionId } = context
      if (context.signal?.aborted) {
        return
      }
      const subscriptionId = `runtime-client-events-${connectionId ?? 'inproc'}-${randomUUID()}`
      await new Promise<void>((resolve) => {
        let open = true
        const end = (): void => {
          if (open) {
            open = false
            runtime.cleanupSubscription(subscriptionId)
          }
        }
        const unsubscribe = runtime.onClientEvent((event) => {
          const repoId = sharedEventRepo(event)
          if (!open || repoId === null) {
            return
          }
          const current = projects.current()
          if (current !== null && current.length === 0) {
            end()
            return
          }
          if (repoId === '*' || current === null || current.includes(repoId)) {
            emit(event)
          }
        })
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            open = false
            unsubscribe()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )
        context.signal?.addEventListener('abort', end, { once: true })
        emit({ type: 'ready', subscriptionId, snapshot: {} })
      })
    }
  }
}
