import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore,
  setAgentSessionAttachmentStore
} from '../agent-session-attachments/agent-session-attachment-store-registry'
import { mcpAppCallRecord } from './mcp-app-call-record'
import { assert, expect, it, beforeEach } from 'vitest'
import {
  McpAppToolOutcomeUnknown,
  acknowledgeMcpAppCall,
  checkMcpAppCall,
  checkMcpAppAdmission,
  reserveMcpAppAdmission,
  invokeMcpAppTool,
  runMcpAppCall
} from './mcp-app-tool-outcome'

function install(root: string) {
  setAgentSessionAttachmentStore(new AgentSessionAttachmentStore(root, { hasSession: () => true }))
}

beforeEach(async () => {
  const previous = getAgentSessionAttachmentStore()
  const claimer = getAgentSessionAttachmentClaimer()
  const root = await mkdtemp(join(tmpdir(), 'orca-app-effects-'))
  install(root)
  return async () => {
    setAgentSessionAttachmentStore(previous, claimer)
    await rm(root, { recursive: true, force: true })
  }
})

it('recovers the same receipt after a downstream error and host restart', async () => {
  const attemptId = '2d7b1366-e27c-4cd8-b541-c6e9ca5e497a'
  const root = getAgentSessionAttachmentStore()!.rootDir
  let effects = 0
  await mkdir(
    join(root, 'mcp-app-outcomes', createHash('sha256').update('restart').digest('hex')),
    { recursive: true }
  )
  let durableAttempt: string | undefined
  const invoke = () =>
    runMcpAppCall(
      'restart',
      'send',
      () =>
        invokeMcpAppTool(async () => {
          durableAttempt = (await mcpAppCallRecord('restart').read())?.attemptId
          effects++
          throw Object.assign(new Error('Internal error'), {
            name: 'CodexAppServerRequestError',
            code: -32603
          })
        }),
      true,
      attemptId
    )
  const lost = await invoke().catch((error: unknown) => {
    assert.instanceOf(error, McpAppToolOutcomeUnknown)
    return error
  })
  expect(durableAttempt).toBe(attemptId)
  assert.isDefined(lost.receipt)
  install(root)
  await expect(checkMcpAppCall('restart')).rejects.toMatchObject({
    receipt: lost.receipt,
    attemptId,
    previousTool: 'send'
  })
  await expect(invoke()).rejects.toMatchObject({ receipt: lost.receipt })
  expect(effects).toBe(1)
  await acknowledgeMcpAppCall('restart', lost.receipt)
  install(root)
  await expect(checkMcpAppCall('restart')).resolves.toBeUndefined()
})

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
  await expect(checkMcpAppCall('legacy')).rejects.toThrow(McpAppToolOutcomeUnknown)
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
  await acknowledgeMcpAppCall('view', receipt)
  await expect(
    runMcpAppCall('view', 'pay', () =>
      invokeMcpAppTool(async () => {
        effects++
        return null
      })
    )
  ).rejects.toMatchObject({ receipt: expect.any(String) })
  await expect(acknowledgeMcpAppCall('view', receipt)).rejects.toThrow(McpAppToolOutcomeUnknown)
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
  await acknowledgeMcpAppCall('view', blocked.receipt)
  await call(false)
  expect(effects).toBe(3)
})

it('requires the same receipt on a phone after an unanswered desktop effect', async () => {
  let effects = 0
  const attempt = (mobile: boolean) =>
    runMcpAppCall('handoff', 'send', () =>
      invokeMcpAppTool(async () => {
        effects++
        if (!mobile) {
          throw new Error('Lost reply')
        }
        return { content: [] }
      })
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
  await expect(acknowledgeMcpAppCall('handoff', 'stale')).rejects.toThrow(McpAppToolOutcomeUnknown)
  await expect(attempt(true)).rejects.toMatchObject({ receipt: lost.receipt, previousTool: 'send' })
  expect(effects).toBe(1)
  await acknowledgeMcpAppCall('handoff', lost.receipt)
  const { receipt } = await attempt(true)
  expect(effects).toBe(2)
  assert.isDefined(receipt)
  await acknowledgeMcpAppCall('handoff', receipt)
})

it('serializes desktop and phone effects per view and releases a rejected call', async () => {
  const busy = Promise.withResolvers<never>()
  const started = Promise.withResolvers<void>()
  const first = runMcpAppCall('busy', 'send', () => {
    started.resolve()
    return busy.promise
  })
  await started.promise
  const call = (key: string) => runMcpAppCall(key, 'list', async () => ({ content: [] }))
  await expect(call('busy')).rejects.toThrow(/still running/)
  const other = await call('other')
  expect(other.result).toEqual({ content: [] })
  assert.isDefined(other.receipt)
  await acknowledgeMcpAppCall('other', other.receipt)
  busy.reject(new Error('declined'))
  await expect(first).rejects.toThrow('declined')
  const desktop = await call('busy')
  assert.isDefined(other.receipt)
  await expect(acknowledgeMcpAppCall('busy', other.receipt!)).rejects.toThrow(
    McpAppToolOutcomeUnknown
  )
  await expect(call('busy')).rejects.toMatchObject({
    receipt: desktop.receipt,
    previousTool: 'list'
  })
  assert.isDefined(desktop.receipt)
  await acknowledgeMcpAppCall('busy', desktop.receipt)
  const phone = await call('busy')
  assert.isDefined(phone.receipt)
  await acknowledgeMcpAppCall('busy', phone.receipt)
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
  const invoke = (reply: unknown) => invokeMcpAppTool(async () => reply)
  await expect(runMcpAppCall(key, 'send', () => invoke({}), true, attempt)).rejects.toMatchObject({
    attemptId: attempt,
    previousTool: 'send',
    receipt: expect.any(String)
  })
  let receipt: string | undefined
  try {
    await checkMcpAppCall(key)
  } catch (error) {
    assert.instanceOf(error, McpAppToolOutcomeUnknown)
    expect(error.attemptId).toBe(attempt)
    receipt = error.receipt
  }
  assert.isDefined(receipt)
  await acknowledgeMcpAppCall(key, receipt)
  await acknowledgeMcpAppCall(key, receipt)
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
