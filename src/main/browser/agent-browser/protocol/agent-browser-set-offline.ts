import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const OnlineState = lazyZodSchema(() => z.object({ result: z.boolean() }))

/** agent-browser reads a bare `set offline` as `on`, so a toggle has to name the opposite state. */
export async function setAgentBrowserOffline(
  state: unknown,
  run: (args: string[]) => Promise<unknown>
): Promise<unknown> {
  if (state) {
    return run(['set', 'offline', String(state)])
  }
  const online = OnlineState.parse(await run(['eval', 'navigator.onLine'])).result
  return run(['set', 'offline', online ? 'on' : 'off'])
}
