import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../core'
import type { RuntimeClientEventStreamMessage } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  getRemoteAgentToolHookRelay,
  serveRemoteAgentToolHookStream
} from './remote-agent-tool-hook-relay'

describe('remote tool hook streams', () => {
  it('filters callers and fans out until each subscription closes', async () => {
    const cleanups = new Map<string, () => void>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The stream uses only these runtime methods.
    const runtime = {
      registerSubscriptionCleanup: (id: string, cleanup: () => void) => {
        cleanups.set(id, cleanup)
      },
      cleanupSubscription: (id: string) => {
        cleanups.get(id)?.()
        cleanups.delete(id)
      }
    } as unknown as RpcContext['runtime']
    const context: RpcContext = {
      runtime,
      clientKind: 'runtime',
      connectionId: 'one',
      callerScope: { kind: 'runtime-paired', grants: [] },
      caller: { kind: 'paired-device', deviceId: 'device' }
    }
    const first: RuntimeClientEventStreamMessage[] = []
    const second: RuntimeClientEventStreamMessage[] = []
    const a = serveRemoteAgentToolHookStream(context, (event) => first.push(event))
    const b = serveRemoteAgentToolHookStream({ ...context, connectionId: 'two' }, (event) =>
      second.push(event)
    )
    const rejectedCallers: Partial<RpcContext>[] = [
      { clientKind: 'mobile' },
      { callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'account' } },
      { callerScope: { kind: 'runtime-paired', grants: [], browser: true } },
      { caller: { kind: 'paired-device', deviceId: 'device', agent: true } }
    ]
    for (const rejected of rejectedCallers) {
      const events: RuntimeClientEventStreamMessage[] = []
      await serveRemoteAgentToolHookStream({ ...context, ...rejected }, (event) =>
        events.push(event)
      )
      expect(events).toEqual([{ type: 'end' }])
    }
    const relay = getRemoteAgentToolHookRelay(runtime)
    const payload = { agent: 'pi', workspaceId: null, tool: 'read', input: {} }
    relay.emit({ phase: 'before', payload })
    relay.emit({ phase: 'after', payload })
    expect(first.slice(1)).toEqual(second.slice(1))
    expect(first.slice(1).map((event) => event.type === 'agentToolCall' && event.phase)).toEqual([
      'before',
      'after'
    ])
    if (first[1].type !== 'agentToolCall' || first[2].type !== 'agentToolCall') {
      throw new Error('missing calls')
    }
    expect(first[1].eventId).toMatch(/^[0-9a-f-]{36}$/)
    expect(first[1].eventId).not.toBe(first[2].eventId)
    expect(first[0].type).toBe('ready')
    if (first[0].type !== 'ready') {
      throw new Error('missing ready')
    }
    runtime.cleanupSubscription(first[0].subscriptionId)
    relay.emit({ phase: 'before', payload })
    expect(first.at(-1)).toEqual({ type: 'end' })
    expect(second.at(-1)).toMatchObject({ type: 'agentToolCall', phase: 'before' })
    if (second[0].type !== 'ready') {
      throw new Error('missing ready')
    }
    runtime.cleanupSubscription(second[0].subscriptionId)
    await Promise.all([a, b])
  })
})
