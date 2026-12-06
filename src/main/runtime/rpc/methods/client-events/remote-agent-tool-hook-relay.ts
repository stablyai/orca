import { randomUUID } from 'node:crypto'
import { boundRemoteAgentToolPayload } from '../../../../../shared/agent-hook-listener/tool-events/agent-tool-payload-bounds'
import type {
  RemoteAgentToolCallClientEvent,
  RuntimeClientEventStreamMessage
} from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { RpcContext } from '../../core'

type Emit = (event: RuntimeClientEventStreamMessage) => void
type Registration = { emit: Emit }

export class RemoteAgentToolHookRelay {
  private registrations = new Set<Registration>()

  register(registration: Registration): () => void {
    this.registrations.add(registration)
    return () => {
      this.registrations.delete(registration)
    }
  }

  wants(): boolean {
    return this.registrations.size > 0
  }

  emit(event: Pick<RemoteAgentToolCallClientEvent, 'phase' | 'payload'>): void {
    const frame: RemoteAgentToolCallClientEvent = {
      type: 'agentToolCall',
      ...event,
      eventId: randomUUID(),
      payload: boundRemoteAgentToolPayload(event.payload)
    }
    for (const registration of this.registrations) {
      try {
        registration.emit(frame)
      } catch {
        /* One closed stream must not block others. */
      }
    }
  }
}

const relays = new WeakMap<RpcContext['runtime'], RemoteAgentToolHookRelay>()
export function getRemoteAgentToolHookRelay(
  runtime: RpcContext['runtime']
): RemoteAgentToolHookRelay {
  let relay = relays.get(runtime)
  if (!relay) {
    relay = new RemoteAgentToolHookRelay()
    relays.set(runtime, relay)
  }
  return relay
}

let sequence = 0
export async function serveRemoteAgentToolHookStream(ctx: RpcContext, emit: Emit): Promise<void> {
  if (
    ctx.clientKind !== 'runtime' ||
    ctx.callerScope?.kind !== 'runtime-paired' ||
    ctx.callerScope.browser === true ||
    ctx.caller?.kind !== 'paired-device' ||
    ctx.caller.agent === true ||
    ctx.connectionId === undefined
  ) {
    emit({ type: 'end' })
    return
  }
  const { runtime, connectionId } = ctx
  const subscriptionId = `runtime-client-events-${connectionId}-tool-hooks-${++sequence}`
  await new Promise<void>((resolve, reject) => {
    const unregister = getRemoteAgentToolHookRelay(runtime).register({ emit })
    const cleanup = () => {
      unregister()
      try {
        emit({ type: 'end' })
      } finally {
        resolve()
      }
    }
    runtime.registerSubscriptionCleanup(subscriptionId, cleanup, connectionId)
    try {
      emit({ type: 'ready', subscriptionId })
    } catch (error) {
      reject(error)
      runtime.cleanupSubscription(subscriptionId)
    }
  })
}
