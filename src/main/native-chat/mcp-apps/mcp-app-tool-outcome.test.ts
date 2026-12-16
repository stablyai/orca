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
    runMcpAppCall('view', mobile, async () => {
      effects++
      return { content: [] }
    })
  const { receipt } = await call(true)
  if (!receipt) {
    throw new Error('Missing mobile receipt')
  }
  await expect(call(false)).rejects.toMatchObject({ receipt })
  await expect(call(true)).rejects.toMatchObject({ receipt })
  expect(effects).toBe(1)
  acknowledgeMcpAppCall('view', receipt)
  await expect(
    runMcpAppCall('view', true, () =>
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
