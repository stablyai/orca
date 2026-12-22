import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { CdpCommandSender } from '../debugger/cdp-command-sender'
import { withTimeout } from './cdp-command-timeout'

const FrameTree = lazyZodSchema(() =>
  z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) })
)
const World = lazyZodSchema(() => z.object({ executionContextId: z.number() }))
const Online = lazyZodSchema(() => z.object({ result: z.object({ value: z.boolean() }) }))

// A bare agent-browser command always enables offline mode. Read outside the page's scripts.
export async function nextOfflineState(send: CdpCommandSender): Promise<'on' | 'off'> {
  const read: CdpCommandSender = (method, params) =>
    withTimeout(send(method, params), 5_000, 'Timed out reading the page’s network state.')
  const { frameTree } = FrameTree.parse(await read('Page.getFrameTree'))
  const { executionContextId } = World.parse(
    await read('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'orca-network-state'
    })
  )
  const { result } = Online.parse(
    await read('Runtime.evaluate', {
      contextId: executionContextId,
      expression: 'navigator.onLine',
      returnByValue: true
    })
  )
  return result.value ? 'on' : 'off'
}
