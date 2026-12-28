import { DurableObject } from 'cloudflare:workers'
import type { Env } from './env'

const PROVIDER_TIMEOUT_MS = 10_000
// Six connections may wait for an answer per request. Inside an object a call counts against whichever
// request came last, so the only safe limit is one for the whole object. A shard also asks
// for tokens and reports its counters.
const CALLS_PER_OBJECT = 4

export type ProviderCall = { url: string; headers: Record<string, string>; body: string }
export type ProviderReply = { status: number; body: string; retryAfter: string | null }

export async function callProvider({ url, headers, body }: ProviderCall): Promise<ProviderReply> {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    // workerd refuses 'error'. Unfollowed, a redirect is an ordinary failed status.
    redirect: 'manual',
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  })
  return {
    status: response.status,
    body: await response.text(),
    retryAfter: response.headers.get('retry-after')
  }
}

// Makes a few calls for a shard that already has its own share open. It stores nothing.
export class ProviderRelay extends DurableObject<Env> {
  async call(call: ProviderCall): Promise<ProviderReply> {
    return await callProvider(call)
  }
}

// Makes the first few calls itself and hands the rest to relays, a few to each. Otherwise a provider
// that hangs for some phones would hold up every other phone of the shard.
export class ProviderCalls {
  // Calls open now: the shard's own, then each relay's.
  private readonly open: number[] = [0]

  constructor(
    private readonly relay: (index: number, call: ProviderCall) => Promise<ProviderReply>
  ) {}

  readonly post = async (call: ProviderCall): Promise<ProviderReply> => {
    const free = this.open.findIndex((calls) => calls < CALLS_PER_OBJECT)
    const place = free === -1 ? this.open.push(0) - 1 : free
    this.open[place]!++
    try {
      return await (place === 0 ? callProvider(call) : this.relay(place, call))
    } finally {
      this.open[place]!--
    }
  }
}
