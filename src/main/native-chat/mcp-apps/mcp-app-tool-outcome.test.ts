import { expect, it } from 'vitest'
import {
  McpAppToolOutcomeUnknown,
  acknowledgeMcpAppCall,
  invokeMcpAppTool,
  runMcpAppCall
} from './mcp-app-tool-outcome'

it('blocks a second client after a lost mobile reply until that exact attempt is acknowledged', async () => {
  let effects = 0
  const call = (mobile: boolean) =>
    runMcpAppCall('view', mobile, mobile ? 'send' : 'list', async () => {
      effects++
      return { content: [] }
    })
  const { receipt } = await call(true)
  if (!receipt) {
    throw new Error('Missing mobile receipt')
  }
  await expect(call(false)).rejects.toMatchObject({ receipt, previousTool: 'send' })
  await expect(call(true)).rejects.toMatchObject({ receipt })
  expect(effects).toBe(1)
  acknowledgeMcpAppCall('view', receipt)
  await expect(
    runMcpAppCall('view', true, 'pay', () =>
      invokeMcpAppTool(
        async () => {
          effects++
          return null
        },
        () => true
      )
    )
  ).rejects.toMatchObject({ receipt: expect.any(String) })
  acknowledgeMcpAppCall('view', receipt)
  const blocked = await call(false).catch((error: unknown) => {
    if (error instanceof McpAppToolOutcomeUnknown) {
      return error
    }
    throw error
  })
  expect(effects).toBe(2)
  if (!blocked.receipt) {
    throw new Error('Missing second receipt')
  }
  acknowledgeMcpAppCall('view', blocked.receipt)
  await call(false)
  expect(effects).toBe(3)
})

it('requires the same receipt on a phone after an unanswered desktop effect', async () => {
  let effects = 0
  const attempt = (mobile: boolean) =>
    runMcpAppCall('handoff', mobile, 'send', () =>
      invokeMcpAppTool(
        async () => {
          effects++
          if (!mobile) {
            throw new Error('Lost reply')
          }
          return { content: [] }
        },
        () => true
      )
    )
  const lost = await attempt(false).catch((error: unknown) => {
    if (error instanceof McpAppToolOutcomeUnknown) {
      return error
    }
    throw error
  })
  if (!(lost instanceof McpAppToolOutcomeUnknown) || !lost.receipt) {
    throw new Error('Missing desktop receipt')
  }
  acknowledgeMcpAppCall('handoff', 'stale')
  await expect(attempt(true)).rejects.toMatchObject({ receipt: lost.receipt, previousTool: 'send' })
  expect(effects).toBe(1)
  acknowledgeMcpAppCall('handoff', lost.receipt)
  const { receipt } = await attempt(true)
  expect(effects).toBe(2)
  if (receipt) {
    acknowledgeMcpAppCall('handoff', receipt)
  }
})

it('serializes desktop and phone effects per view and releases a rejected call', async () => {
  const busy = Promise.withResolvers<never>()
  const first = runMcpAppCall('busy', false, 'send', () => busy.promise)
  const call = (key: string, mobile: boolean) =>
    runMcpAppCall(key, mobile, 'list', async () => ({ content: [] }))
  await expect(call('busy', false)).rejects.toThrow(/still running/)
  await expect(call('busy', true)).rejects.toThrow(/still running/)
  await expect(call('other', false)).resolves.toEqual({ result: { content: [] } })
  busy.reject(new Error('declined'))
  await expect(first).rejects.toThrow('declined')
  await expect(call('busy', false)).resolves.toEqual({ result: { content: [] } })
})
