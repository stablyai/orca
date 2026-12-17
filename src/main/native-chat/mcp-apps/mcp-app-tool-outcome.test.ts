import { assert, expect, it } from 'vitest'
import {
  McpAppToolOutcomeUnknown,
  acknowledgeMcpAppCall,
  checkMcpAppCall,
  checkMcpAppAdmission,
  reserveMcpAppAdmission,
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
  expect(() => acknowledgeMcpAppCall('view', receipt)).toThrow(McpAppToolOutcomeUnknown)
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
  expect(() => acknowledgeMcpAppCall('handoff', 'stale')).toThrow(McpAppToolOutcomeUnknown)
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
  expect(() => acknowledgeMcpAppCall('busy', other.receipt!)).toThrow(McpAppToolOutcomeUnknown)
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

it('blocks inspection and retries through validation and identifies malformed outcomes', async () => {
  const key = 'admission'
  const attempt = 'e140344e-3e77-49f1-b614-4456cec26d81'
  {
    using _validation = reserveMcpAppAdmission(key)
    expect(() => checkMcpAppAdmission(key)).toThrow(/still running/)
    expect(() => reserveMcpAppAdmission(key)).toThrow(/still running/)
    expect(() => checkMcpAppAdmission('another view')).not.toThrow()
  }
  checkMcpAppAdmission(key)
  const invoke = (reply: unknown) =>
    invokeMcpAppTool(
      async () => reply,
      () => false
    )
  await expect(runMcpAppCall(key, 'send', () => invoke({}), true, attempt)).rejects.toMatchObject({
    attemptId: attempt,
    previousTool: 'send',
    receipt: expect.any(String)
  })
  let receipt: string | undefined
  try {
    checkMcpAppCall(key)
  } catch (error) {
    assert.instanceOf(error, McpAppToolOutcomeUnknown)
    expect(error.attemptId).toBe(attempt)
    receipt = error.receipt
  }
  assert.isDefined(receipt)
  acknowledgeMcpAppCall(key, receipt)
  acknowledgeMcpAppCall(key, receipt)
  for (const reply of [
    { content: null },
    { content: [{}] },
    { isError: false },
    { content: [], isError: 'false' }
  ]) {
    await expect(invoke(reply)).rejects.toThrow(McpAppToolOutcomeUnknown)
  }
  expect(await invoke({ content: [] })).toEqual({ content: [] })
  expect(await invoke({ structuredContent: {} })).toEqual({ content: [], structuredContent: {} })
})
