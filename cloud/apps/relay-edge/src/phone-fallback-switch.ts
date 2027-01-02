// Off switch for the phone's own second address. A phone that cannot open the address its computer
// was given may try our other one, and marks only those upgrades. Key `phone-fallback` in the
// EDGE_SWITCHES namespace set to `refuse` answers them 403; anything else allows them. A KV key and
// not a var: changing a var makes a new version, which resets every live phone session.
import type { Env } from './env'
import type { Ingress } from './ingress'
import { metric, requestPlace } from './metrics'

const FALLBACK_HEADER = 'x-orca-relay-fallback'
const SWITCH_KEY = 'phone-fallback'
// The shortest KV allows: how long a flip can take to reach a colo that read the old value.
const SWITCH_CACHE_S = 30
// A slow read must not hold up a phone; it is then allowed.
const SWITCH_READ_MS = 500

export async function refusesPhoneFallback(
  env: Env,
  request: Request,
  ingress: Ingress | null
): Promise<boolean> {
  if (request.headers.get(FALLBACK_HEADER) !== '1') {
    return false
  }
  const label = await decide(env)
  metric(env, 'phone_fallback', 1, label, [], '', requestPlace(request, ingress))
  return label === 'refused'
}

async function decide(env: Env): Promise<'refused' | 'allowed' | 'unreadable'> {
  if (!env.EDGE_SWITCHES) {
    return 'allowed'
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const value = await Promise.race([
      env.EDGE_SWITCHES.get(SWITCH_KEY, { cacheTtl: SWITCH_CACHE_S }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('phone_fallback_switch_slow')), SWITCH_READ_MS)
      })
    ])
    return value?.trim() === 'refuse' ? 'refused' : 'allowed'
  } catch {
    return 'unreadable'
  } finally {
    clearTimeout(timer)
  }
}
