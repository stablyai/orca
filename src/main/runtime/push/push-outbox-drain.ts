import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import type { PushGatewayClient } from './push-gateway-client'
import type { PushUnregisterOutbox } from './push-unregister-outbox'

type DrainContext = {
  registry: DeviceRegistry
  outbox: PushUnregisterOutbox
  client: PushGatewayClient
  deviceOperations: Map<string, Promise<void>>
}

/** Deletes one queued registration; a registration the device re-attached to is left alone. */
async function deleteQueued(
  ctx: DrainContext,
  reqId: string,
  registrationId: string
): Promise<boolean> {
  if (!ctx.outbox.pending().some((item) => item.reqId === reqId)) {
    return true
  }
  if (!(await ctx.client.deleteDevice(registrationId))) {
    return false
  }
  ctx.outbox.remove(reqId)
  return true
}

/** Drains the queued unregisters; resolves true when any of them should be retried later. */
export async function drainPushUnregisterOutbox(ctx: DrainContext): Promise<boolean> {
  let retryable = false
  // Every enqueue requests a flush; the outer loop owns work added during this pass.
  for (const item of ctx.outbox.pending()) {
    try {
      const deleted = await runKeyedSerializedOperation(ctx.deviceOperations, item.deviceId, () => {
        // Failed local removal must not delete a still-attached gateway registration.
        if (
          ctx.registry.getDevice(item.deviceId)?.pushRegistration?.registrationId ===
          item.registrationId
        ) {
          return Promise.resolve(false)
        }
        return deleteQueued(ctx, item.reqId, item.registrationId)
      })
      if (!deleted) {
        retryable = true
      }
    } catch (error) {
      // One bad delete must not strand the rest of the queue.
      console.warn('[push] Failed to drain the push unregister outbox:', error)
      retryable = true
    }
  }
  return retryable
}

export { deleteQueued as deleteQueuedPushRegistration }
