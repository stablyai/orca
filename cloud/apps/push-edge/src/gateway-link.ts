import { deriveEdgeLinkKeys } from '@orca-cloud/push-contract/edge-session-token'
import type { Env } from './env'

// A private call to the gateway. Throws unless it answers 2xx.
export async function askGateway(
  env: Env,
  path: string,
  body: unknown,
  timeoutMs: number
): Promise<unknown> {
  const { internalBearer } = await deriveEdgeLinkKeys(env.EDGE_LINK_SECRET)
  const response = await fetch(`${env.GATEWAY_ORIGIN}/internal/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${internalBearer}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`gateway status ${response.status}`)
  }
  return await response.json()
}
