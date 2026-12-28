import { deriveEdgeLinkKeys } from '@orca-cloud/push-contract/edge-session-token'
import type { Env } from './env'
import { callProvider, type ProviderCall, type ProviderReply } from './provider-request'

// A private call to the gateway. Throws unless it answers 200 in time.
export async function askGateway(
  env: Env,
  path: string,
  body: unknown,
  timeoutMs: number,
  post: (call: ProviderCall) => Promise<ProviderReply> = callProvider
): Promise<unknown> {
  const { internalBearer } = await deriveEdgeLinkKeys(env.EDGE_LINK_SECRET)
  const call = post({
    url: `${env.GATEWAY_ORIGIN}/internal/${path}`,
    headers: { authorization: `Bearer ${internalBearer}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  const reply = await Promise.race([call, scheduler.wait(timeoutMs)])
  if (reply?.status !== 200) {
    throw new Error(`gateway status ${reply?.status ?? 'timeout'}`)
  }
  return JSON.parse(reply.body)
}
