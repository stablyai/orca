import {
  createCloudBotsGatewayClient,
  type CloudBotsGatewayFailure,
  type CloudBotsGatewayOp,
  type CloudBotsGatewayParams,
  type CloudBotsGatewayValue
} from '../../../src/shared/cloud-bots-gateway/cloud-bots-gateway-client'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import type { CloudControlPlane } from '../cloud/cloud-control-plane-request'
import { loadCloudControlPlane } from '../cloud/cloud-session'

// Cloud bots from the phone: the same device-signed control-plane session as cloud workspaces, sent
// through Sandbox Control's gateway (/v1/team/cloud-bots/*). The phone holds no bots token; the
// gateway vouches for each request and the server decides every permission.

/** A failed cloud-bots call, carrying the gateway's or the connector's answer. */
export class CloudBotsRequestError extends Error {
  constructor(readonly failure: CloudBotsGatewayFailure) {
    super(failure.code)
    this.name = 'CloudBotsRequestError'
  }
}

export type CloudBotsCall = <K extends CloudBotsGatewayOp>(
  op: K,
  params: CloudBotsGatewayParams<K>,
  options?: { signal?: AbortSignal; requestId?: string }
) => Promise<CloudBotsGatewayValue<K>>

/** A caller bound to one control plane; tests pass a fake plane with a fake fetch. */
export function cloudBotsCaller(plane: CloudControlPlane): CloudBotsCall {
  const client = createCloudBotsGatewayClient({
    baseUrl: plane.baseUrl,
    token: plane.token,
    newRequestId: randomV4Uuid,
    ...(plane.fetch ? { fetch: plane.fetch } : {})
  })
  return async (op, params, options) => {
    const result = await client.call(op, params, options)
    if (!result.ok) {
      throw new CloudBotsRequestError(result.error)
    }
    return result.value
  }
}

/** Cloud bots as this enrolled phone, or null before enrollment. */
export async function loadCloudBotsCaller(): Promise<CloudBotsCall | null> {
  const plane = await loadCloudControlPlane()
  return plane ? cloudBotsCaller(plane) : null
}

export function cloudBotsFailureOf(error: unknown): CloudBotsGatewayFailure | null {
  return error instanceof CloudBotsRequestError ? error.failure : null
}
