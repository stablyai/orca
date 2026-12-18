import { agentSessionAttachmentStoreRoot } from '../agent-session-attachments/agent-session-attachment-references'
import { mcpAppCallDirectoryName } from './mcp-app-call-directories'
import { McpAppConfirmationRequired } from './mcp-app-confirmation'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore,
  setAgentSessionAttachmentStore
} from '../agent-session-attachments/agent-session-attachment-store-registry'
import {
  checkMcpAppAdmission,
  reserveMcpAppAdmission,
  tryLockMcpAppChats
} from './mcp-app-admission'
import { canForgetMcpAppCalls, mcpAppCallRecord } from './mcp-app-call-record'
import { assert, expect, it, beforeEach } from 'vitest'
import {
  McpAppToolOutcomeUnknown,
  acknowledgeMcpAppCall,
  checkMcpAppCall,
  recoverMcpAppCalls,
  invokeMcpAppTool,
  runMcpAppCall
} from './mcp-app-tool-outcome'

function viewKey(view: string) {
  return { sessionId: 'chat', view }
}

function callTool(
  view: string,
  tool: string,
  invoke: () => Promise<unknown>,
  delivery = true,
  attemptId?: string
) {
  return runMcpAppCall(
    viewKey(view),
    tool,
    async () => ({ invoke, check: () => {} }),
    () => {},
    delivery,
    attemptId
  )
}

function install(root: string) {
  setAgentSessionAttachmentStore(new AgentSessionAttachmentStore(root, { hasSession: () => true }))
}

beforeEach(async () => {
  const previous = getAgentSessionAttachmentStore()
  const claimer = getAgentSessionAttachmentClaimer()
  const root = await mkdtemp(join(tmpdir(), 'orca-app-effects-'))
  install(agentSessionAttachmentStoreRoot(root))
  return async () => {
    setAgentSessionAttachmentStore(previous, claimer)
    await rm(root, { recursive: true, force: true })
  }
})

it('does not write a receipt for a declined call and refuses unrecorded dispatch', async () => {
  const root = getAgentSessionAttachmentStore()!.rootDir
  const key = viewKey('refused')
  let effects = 0
  const prepare = async () => ({
    check: () => {},
    invoke: async () => {
      effects++
      return { content: [] }
    }
  })
  const refuse = () => {
    throw new McpAppConfirmationRequired('send')
  }
  await expect(
    runMcpAppCall(
      key,
      'send',
      async () => {
        expect(await mcpAppCallRecord(key).read()).toBeNull()
        return refuse()
      },
      () => {}
    )
  ).rejects.toThrow(McpAppConfirmationRequired)
  await expect(runMcpAppCall(key, 'send', prepare, refuse)).rejects.toThrow(
    McpAppConfirmationRequired
  )
  await expect(checkMcpAppCall(key)).resolves.toBeUndefined()
  const unavailable = async () => {
    await mkdir(root, { recursive: true })
    await writeFile(join(root, 'mcp-app-outcomes'), 'not a directory', { flag: 'wx' })
    return prepare()
  }
  await expect(runMcpAppCall(key, 'send', unavailable, () => {}, false)).rejects.toThrow(/storage/)
  expect(effects).toBe(0)
})

it('drops a prepared call if its provider changes during publication', async () => {
  const key = viewKey('changed')
  let current = true
  let effects = 0
  const prepare = async () => ({
    check: () => {
      if (!current) {
        throw new Error('Lost connection')
      }
      queueMicrotask(() => {
        current = false
      })
    },
    invoke: async () => {
      effects++
      return { content: [] }
    }
  })
  await expect(runMcpAppCall(key, 'send', prepare, () => {})).rejects.toThrow('Lost connection')
  expect(effects).toBe(0)
  await checkMcpAppCall(key)
})

it('recovers the same receipt after a downstream error and host restart', async () => {
  const attemptId = '2d7b1366-e27c-4cd8-b541-c6e9ca5e497a'
  const root = getAgentSessionAttachmentStore()!.rootDir
  let effects = 0
  await mkdir(
    join(
      root,
      'mcp-app-outcomes',
      mcpAppCallDirectoryName('chat', createHash('sha256').update('restart').digest('hex'))
    ),
    { recursive: true }
  )
  let durableAttempt: string | undefined
  const invoke = () =>
    callTool(
      'restart',
      'send',
      async () => {
        durableAttempt = (await mcpAppCallRecord(viewKey('restart')).read())?.attemptId
        effects++
        throw Object.assign(new Error('Internal error'), {
          name: 'CodexAppServerRequestError',
          code: -32603
        })
      },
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
  await expect(checkMcpAppCall(viewKey('restart'))).rejects.toMatchObject({
    receipt: lost.receipt,
    attemptId,
    previousTool: 'send'
  })
  await expect(invoke()).rejects.toMatchObject({ receipt: lost.receipt })
  expect(effects).toBe(1)
  await acknowledgeMcpAppCall(viewKey('restart'), lost.receipt)
  install(root)
  await expect(checkMcpAppCall(viewKey('restart'))).resolves.toBeUndefined()
})

it('keeps the provider reply and a retry barrier if receipt removal fails', async () => {
  const root = getAgentSessionAttachmentStore()!.rootDir
  const ledger = join(root, 'mcp-app-outcomes')
  const offline = join(root, 'offline')
  const result = { content: [{ type: 'text', text: 'delivered' }] }
  const send = () =>
    callTool(
      'offline',
      'send',
      async () => {
        await rename(ledger, offline)
        return result
      },
      false
    )
  expect(await send()).toEqual({ result })
  await rename(offline, ledger)
  await expect(send()).rejects.toMatchObject({ previousTool: 'send', receipt: expect.any(String) })
})

it('excludes deletion across the full chat lineage until provider settlement', async () => {
  const lineage = ['parent', 'chat']
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const send = async () => {
    using _admission = reserveMcpAppAdmission('busy', 'chat')
    return await callTool(
      'busy',
      'send',
      async () => {
        started.resolve()
        await finish.promise
        return { content: [] }
      },
      false
    )
  }
  const pending = send()
  await started.promise
  try {
    expect(tryLockMcpAppChats(lineage)).toBeNull()
    using _parent = reserveMcpAppAdmission('free', 'parent')
    expect(tryLockMcpAppChats(['chat'])).toBeNull()
  } finally {
    finish.resolve()
  }
  await pending
  {
    using lock = tryLockMcpAppChats(lineage)
    assert.isNotNull(lock)
    expect(tryLockMcpAppChats(['parent'])).toBeNull()
    await expect(send()).rejects.toThrow(/cleared/)
    using _other = reserveMcpAppAdmission('other', 'unrelated')
  }
  await expect(send()).resolves.toEqual({ result: { content: [] } })
})

it('retains settled calls across restart until the originating phone or desktop verifies them', async () => {
  const owner = { ...viewKey('transfer'), mobileDeviceId: 'first' }
  const other = { ...owner, mobileDeviceId: 'second' }
  const { receipt } = await runMcpAppCall(
    owner,
    'send',
    async () => ({ check: () => {}, invoke: async () => ({ content: [] }) }),
    () => {}
  )
  assert.isDefined(receipt)
  install(getAgentSessionAttachmentStore()!.rootDir)
  const canForget = async (ids: string[]) => {
    using lock = tryLockMcpAppChats(ids)
    assert.isNotNull(lock)
    return await canForgetMcpAppCalls({}, ids)
  }
  expect(await canForget(['parent', 'chat'])).toBe(false)
  expect(await canForget(['other'])).toBe(true)
  await expect(checkMcpAppCall(other)).rejects.toThrow(/original device/)
  await expect(acknowledgeMcpAppCall(other, receipt)).rejects.toThrow(/original device/)
  await expect(checkMcpAppCall(viewKey('transfer'))).rejects.toMatchObject({ receipt })
  await acknowledgeMcpAppCall(owner, receipt)
  expect(await canForget(['parent', 'chat'])).toBe(true)
})

it('releases legacy successes but keeps unknown effects inspectable without replay', async () => {
  const legacy = () => callTool('legacy', 'read', async () => ({ content: [] }), false)
  expect((await legacy()).receipt).toBeUndefined()
  expect((await legacy()).receipt).toBeUndefined()
  await expect(
    callTool(
      'legacy',
      'send',
      async () => {
        throw new McpAppToolOutcomeUnknown()
      },
      false
    )
  ).rejects.toMatchObject({ previousTool: 'send' })
  await expect(checkMcpAppCall(viewKey('legacy'))).rejects.toThrow(McpAppToolOutcomeUnknown)
  await expect(legacy()).rejects.toMatchObject({
    previousTool: 'send',
    receipt: expect.any(String)
  })
})

it('settles a replaced view by chat and receipt without clearing active or newer calls', async () => {
  const list = (session = 'chat') =>
    recoverMcpAppCalls(session, { inspectChatOutcomes: true }, () => {})
  const settle = (session: string, slot: string, receipt: string, check = () => {}) =>
    recoverMcpAppCalls(session, { slot, acknowledgeChatOutcome: receipt }, check)
  const { receipt } = await callTool('replaced', 'send', async () => {
    const [active] = (await list()).calls
    assert.isDefined(active)
    expect(active.running).toBe(true)
    await expect(settle('chat', active.slot, active.receipt)).rejects.toThrow(/running/)
    return { content: [] }
  })
  assert.isDefined(receipt)
  install(getAgentSessionAttachmentStore()!.rootDir)
  const [old] = (await list()).calls
  assert.isDefined(old)
  expect(old).toMatchObject({ tool: 'send', receipt, running: false })
  expect((await list('other')).calls).toEqual([])
  await expect(settle('other', old.slot, receipt)).rejects.toThrow()
  let checks = 0
  await expect(
    settle('chat', old.slot, receipt, () => {
      if (++checks > 1) {
        throw new Error('Chat removed')
      }
    })
  ).rejects.toThrow('Chat removed')
  const newer = await callTool('replacement', 'send', async () => ({ content: [] }))
  {
    using _validation = reserveMcpAppAdmission('unresolved alias', 'chat')
    await expect(settle('chat', old.slot, receipt)).rejects.toThrow(/running/)
    await expect(callTool('replaced', 'send', async () => ({ content: [] }))).rejects.toMatchObject(
      { receipt }
    )
  }
  const clearing = settle('chat', old.slot, receipt)
  expect(() => reserveMcpAppAdmission('unresolved alias', 'chat')).toThrow(/cleared/)
  await clearing
  await checkMcpAppCall(viewKey('replaced'))
  await expect(checkMcpAppCall(viewKey('replacement'))).rejects.toMatchObject({
    receipt: newer.receipt
  })
  const later = await callTool('replaced', 'pay', async () => ({ content: [] }))
  await expect(settle('chat', old.slot, receipt)).rejects.toThrow(/changed/)
  await expect(checkMcpAppCall(viewKey('replaced'))).rejects.toMatchObject({
    receipt: later.receipt
  })
})

it('blocks a second client after a lost mobile reply until that exact attempt is acknowledged', async () => {
  let effects = 0
  const call = (mobile: boolean) =>
    callTool('view', mobile ? 'send' : 'list', async () => {
      effects++
      return { content: [] }
    })
  const { receipt } = await call(true)
  assert.isDefined(receipt)
  await expect(call(false)).rejects.toMatchObject({ receipt, previousTool: 'send' })
  await expect(call(true)).rejects.toMatchObject({ receipt })
  expect(effects).toBe(1)
  await acknowledgeMcpAppCall(viewKey('view'), receipt)
  await expect(
    callTool('view', 'pay', async () => {
      effects++
      return null
    })
  ).rejects.toMatchObject({ receipt: expect.any(String) })
  await expect(acknowledgeMcpAppCall(viewKey('view'), receipt)).rejects.toThrow(
    McpAppToolOutcomeUnknown
  )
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
  await acknowledgeMcpAppCall(viewKey('view'), blocked.receipt)
  await call(false)
  expect(effects).toBe(3)
})

it('requires the same receipt on a phone after an unanswered desktop effect', async () => {
  let effects = 0
  const attempt = (mobile: boolean) =>
    callTool('handoff', 'send', async () => {
      effects++
      if (!mobile) {
        throw new Error('Lost reply')
      }
      return { content: [] }
    })
  const lost = await attempt(false).catch((error: unknown) => {
    if (error instanceof McpAppToolOutcomeUnknown) {
      return error
    }
    throw error
  })
  if (!(lost instanceof McpAppToolOutcomeUnknown) || !lost.receipt) {
    throw new Error('Missing desktop receipt')
  }
  await expect(acknowledgeMcpAppCall(viewKey('handoff'), 'stale')).rejects.toThrow(
    McpAppToolOutcomeUnknown
  )
  await expect(attempt(true)).rejects.toMatchObject({ receipt: lost.receipt, previousTool: 'send' })
  expect(effects).toBe(1)
  await acknowledgeMcpAppCall(viewKey('handoff'), lost.receipt)
  const { receipt } = await attempt(true)
  expect(effects).toBe(2)
  assert.isDefined(receipt)
  await acknowledgeMcpAppCall(viewKey('handoff'), receipt)
})

it('serializes desktop and phone effects per view and releases a rejected call', async () => {
  const busy = Promise.withResolvers<never>()
  const started = Promise.withResolvers<void>()
  const first = runMcpAppCall(
    viewKey('busy'),
    'send',
    () => {
      started.resolve()
      return busy.promise
    },
    () => {}
  )
  await started.promise
  const call = (key: string) => callTool(key, 'list', async () => ({ content: [] }))
  await expect(call('busy')).rejects.toThrow(/still running/)
  const other = await call('other')
  expect(other.result).toEqual({ content: [] })
  assert.isDefined(other.receipt)
  await acknowledgeMcpAppCall(viewKey('other'), other.receipt)
  busy.reject(new Error('declined'))
  await expect(first).rejects.toThrow('declined')
  const desktop = await call('busy')
  assert.isDefined(other.receipt)
  await expect(acknowledgeMcpAppCall(viewKey('busy'), other.receipt!)).rejects.toThrow(
    McpAppToolOutcomeUnknown
  )
  await expect(call('busy')).rejects.toMatchObject({
    receipt: desktop.receipt,
    previousTool: 'list'
  })
  assert.isDefined(desktop.receipt)
  await acknowledgeMcpAppCall(viewKey('busy'), desktop.receipt)
  const phone = await call('busy')
  assert.isDefined(phone.receipt)
  await acknowledgeMcpAppCall(viewKey('busy'), phone.receipt)
})

it('blocks inspection and retries through validation and identifies malformed outcomes', async () => {
  const key = 'admission'
  const attempt = 'e140344e-3e77-49f1-b614-4456cec26d81'
  {
    using _validation = reserveMcpAppAdmission(key, 'chat')
    expect(() => checkMcpAppAdmission(key)).toThrow(/still running/)
    expect(() => reserveMcpAppAdmission(key, 'chat')).toThrow(/still running/)
    expect(() => checkMcpAppAdmission('another view')).not.toThrow()
  }
  checkMcpAppAdmission(key)
  const invoke = (reply: unknown) => invokeMcpAppTool(async () => reply)
  await expect(callTool(key, 'send', async () => ({}), true, attempt)).rejects.toMatchObject({
    attemptId: attempt,
    previousTool: 'send',
    receipt: expect.any(String)
  })
  let receipt: string | undefined
  try {
    await checkMcpAppCall(viewKey(key))
  } catch (error) {
    assert.instanceOf(error, McpAppToolOutcomeUnknown)
    expect(error.attemptId).toBe(attempt)
    receipt = error.receipt
  }
  assert.isDefined(receipt)
  await acknowledgeMcpAppCall(viewKey(key), receipt)
  await acknowledgeMcpAppCall(viewKey(key), receipt)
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
