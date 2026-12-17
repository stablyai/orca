import { assert, expect, it } from 'vitest'
import {
  McpAppToolOutcomeUnknown,
  acknowledgeMcpAppCall,
  checkMcpAppCall,
  invokeMcpAppTool,
  runMcpAppCall
} from './mcp-app-tool-outcome'

it('releases legacy successes but keeps unknown effects inspectable without replay', async () => {
  const legacy = () => runMcpAppCall('legacy', 'read', async () => ({ content: [] }), false)
  expect((await legacy()).receipt).toBeUndefined()
  expect((await legacy()).receipt).toBeUndefined()
  await expect(
    runMcpAppCall(
      'legacy',
      'send',
      async () => {
        throw new McpAppToolOutcomeUnknown()
      },
      false
    )
  ).rejects.toMatchObject({ previousTool: 'send' })
  expect(() => checkMcpAppCall('legacy')).toThrow(McpAppToolOutcomeUnknown)
  await expect(legacy()).rejects.toMatchObject({
    previousTool: 'send',
    receipt: expect.any(String)
  })
})

it('blocks a second client after a lost mobile reply until that exact attempt is acknowledged', async () => {
  let effects = 0
  const call = (mobile: boolean) =>
    runMcpAppCall('view', mobile ? 'send' : 'list', async () => {
      effects++
      return { content: [] }
    })
  const { receipt } = await call(true)
  assert.isDefined(receipt)
  await expect(call(false)).rejects.toMatchObject({ receipt, previousTool: 'send' })
  await expect(call(true)).rejects.toMatchObject({ receipt })
  expect(effects).toBe(1)
  acknowledgeMcpAppCall('view', receipt)
  await expect(
    runMcpAppCall('view', 'pay', () =>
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
    runMcpAppCall('handoff', 'send', () =>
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
  assert.isDefined(receipt)
  acknowledgeMcpAppCall('handoff', receipt)
})

it('serializes desktop and phone effects per view and releases a rejected call', async () => {
  const busy = Promise.withResolvers<never>()
  const first = runMcpAppCall('busy', 'send', () => busy.promise)
  const call = (key: string) => runMcpAppCall(key, 'list', async () => ({ content: [] }))
  await expect(call('busy')).rejects.toThrow(/still running/)
  const other = await call('other')
  expect(other.result).toEqual({ content: [] })
  assert.isDefined(other.receipt)
  acknowledgeMcpAppCall('other', other.receipt)
  busy.reject(new Error('declined'))
  await expect(first).rejects.toThrow('declined')
  const desktop = await call('busy')
  assert.isDefined(other.receipt)
  acknowledgeMcpAppCall('busy', other.receipt)
  await expect(call('busy')).rejects.toMatchObject({
    receipt: desktop.receipt,
    previousTool: 'list'
  })
  assert.isDefined(desktop.receipt)
  acknowledgeMcpAppCall('busy', desktop.receipt)
  const phone = await call('busy')
  assert.isDefined(phone.receipt)
  acknowledgeMcpAppCall('busy', phone.receipt)
})
