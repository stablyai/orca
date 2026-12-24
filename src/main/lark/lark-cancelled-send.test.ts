import { mkdtempSync, rmSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerLocalChatActions } from '../local-connectors/chat-actions'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { CONNECTOR_ACT_METHOD } from '../runtime/rpc/methods/connector-act'
import { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import { readRuntimeMetadata } from '../runtime/rpc/server/runtime-metadata'
import { larkChatActions } from './lark-actions'
import { invalidateLarkDirectory } from './lark-people-directory'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_cancelled_send'
const { postConnectorAction } = vi.hoisted(() => ({ postConnectorAction: vi.fn() }))

vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: () => ({ id: 'bot-1', name: 'Scout', larkApps: [{ appId: APP_ID }] })
}))
vi.mock('../bots/bot-turn-for', () => ({ botTurnFor: async () => 'owner' }))
vi.mock('../connector-cloud/connector-actions', () => ({ postConnectorAction }))

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function startHost(client: Record<string, unknown>) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-lark-cancel-'))
  const stateStore = new LarkStateStore(':memory:')
  invalidateLarkDirectory(APP_ID)
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  Object.assign(runtime, {
    larkHost: { stateStore, getRestClient: () => client, listAppStates: async () => [] },
    getConnectorCloud: () => ({ cloudFeatures: () => new Set(['actions']), status: () => 'ok' })
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [CONNECTOR_ACT_METHOD],
    userDataPath
  })
  await server.start()
  const unregister = registerLocalChatActions(larkChatActions)
  cleanups.push(
    () => rmSync(userDataPath, { recursive: true, force: true }),
    () => stateStore.close(),
    unregister,
    () => server.stop()
  )
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  return async (params: Record<string, unknown>): Promise<Socket> => {
    const socket = connect(transports[0]!.endpoint)
    socket.on('error', () => {})
    await new Promise<void>((resolve) => socket.once('connect', resolve))
    const request = { id: 'act-1', authToken, method: 'connector.act', params }
    socket.write(`${JSON.stringify(request)}\n`)
    return socket
  }
}

describe('a connector action whose CLI goes away', () => {
  it('sends nothing to Lark when the CLI disconnects during the name lookup', async () => {
    const lookup = Promise.withResolvers<{ items: object[]; hasMore: boolean }>()
    const listChats = vi.fn(() => lookup.promise)
    const sendMessage = vi.fn(async () => ({ messageId: 'om_1', chatId: 'oc_ops' }))
    const act = await startHost({ listChats, sendMessage, authedGet: async () => ({ data: {} }) })
    const acted = vi.spyOn(larkChatActions, 'act')
    cleanups.push(() => acted.mockRestore())
    const socket = await act({
      sessionId: 's-1',
      source: 'lark',
      verb: 'post',
      ref: 'Ops',
      args: { text: 'Deploy now', postId: 'p-1' }
    })
    await vi.waitFor(() => expect(listChats).toHaveBeenCalled())
    socket.destroy()
    await vi.waitFor(() => expect(acted.mock.calls[0]![1].signal?.aborted).toBe(true))
    lookup.resolve({ items: [{ chatId: 'oc_ops', name: 'Ops' }], hasMore: false })
    expect(await acted.mock.results[0]!.value).toMatchObject({ refusal: 'request_aborted' })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('leaves a cloud post running, so its outcome is still recorded', async () => {
    let signal: AbortSignal | undefined
    const answer = Promise.withResolvers<unknown>()
    postConnectorAction.mockImplementation((_cloud, _request, given: AbortSignal) => {
      signal = given
      return answer.promise
    })
    const dispatched = vi.spyOn(RpcDispatcher.prototype, 'dispatch')
    cleanups.push(() => dispatched.mockRestore())
    const act = await startHost({})
    const socket = await act({
      sessionId: 's-1',
      source: 'slack',
      verb: 'post',
      ref: 'slack:T1:C1',
      args: { text: 'Deploy now', postId: 'p-2' }
    })
    await vi.waitFor(() => expect(signal).toBeDefined())
    socket.destroy()
    await vi.waitFor(() =>
      expect(dispatched.mock.calls[0]![1]?.connectionSignal?.aborted).toBe(true)
    )
    expect(signal!.aborted).toBe(false)
    answer.resolve({ ok: true, value: { ok: true, result: {} } })
  })
})
