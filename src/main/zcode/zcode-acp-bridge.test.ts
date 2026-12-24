import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AcpSessionRuntime } from '../acp/protocol/acp-session-runtime'
import type { AcpPermissionHandler } from '../acp/protocol/acp-permission-requests'
import { acpConnectionProtocolOptions } from '../acp/launch/acp-client-info'
import { acpSpecRelays } from '../acp/process/acp-relay-work-markers'
import { ZCODE_LAUNCH_SPEC } from './zcode-acp-launch-spec'
import { createIncrementalNdjsonFramer } from '../../shared/json-stream/main-process-ndjson-framer'

const ref = { providerId: 'account:bigmodel-individual-coding-plan', modelId: 'GLM-5.4' }
const id = `${ref.providerId}/${ref.modelId}`
const sessionId = 'test-session'

function fixture(
  options: {
    resumeMode?: string
    malformedCompletion?: boolean
    onPermission?: AcpPermissionHandler
    onFrame?: (
      frame: Record<string, unknown>,
      helpers: {
        send: (value: unknown) => void
        event: (type: string, payload: unknown, turnId?: string) => void
      }
    ) => boolean | void
  } = {}
) {
  const input = new PassThrough()
  const output = new PassThrough()
  const frames: Record<string, unknown>[] = []
  const events: unknown[] = []
  const client = new AcpSessionRuntime(input, output, {
    ...acpConnectionProtocolOptions(ZCODE_LAUNCH_SPEC),
    onPermission:
      options.onPermission ?? (() => ({ outcome: { outcome: 'selected', optionId: 'allow' } }))
  })
  client.subscribe((event) => events.push(event))
  const send = (value: unknown) => input.write(`${JSON.stringify(value)}\n`)
  const event = (type: string, payload: unknown, turnId?: string) =>
    send({
      method: 'session/event',
      params: { sessionId, ...(turnId ? { turnId } : {}), type, payload }
    })
  const framer = createIncrementalNdjsonFramer(
    (raw) => {
      const frame = z.record(z.string(), z.unknown()).parse(raw)
      frames.push(frame)
      if (options.onFrame?.(frame, { send, event }) === true) {
        return
      }
      const { method, id: frameId } = z
        .object({ method: z.string().optional(), id: z.union([z.number(), z.string()]) })
        .parse(frame)
      switch (method) {
        case 'session/create':
        case 'session/resume':
          input.write('non-json diagnostic banner line\n')
          send({ id: frameId, result: { session: { sessionId } } })
          break
        case 'session/subscribe':
          send({
            id: frameId,
            result: {
              snapshot: {
                settings: {
                  ...(options.resumeMode !== undefined
                    ? { mode: { current: options.resumeMode } }
                    : {}),
                  model: {
                    current: { ...ref, options: { reasoningLevel: 'high' } },
                    available: [
                      {
                        ref,
                        label: 'GLM 5.4',
                        reasoning: {
                          defaultLevel: 'high',
                          levels: [
                            { value: 'low', label: 'low' },
                            { value: 'high', label: 'high' },
                            { value: 'max', label: 'max' }
                          ]
                        }
                      }
                    ]
                  }
                }
              }
            }
          })
          break
        case 'session/send':
          send({ id: frameId, result: { accepted: true, turnId: 'turn-1' } })
          event('turn.started', { turnNumber: 1, input: 'test' }, 'turn-1')
          if (options.malformedCompletion) {
            event('turn.completed', null, 'turn-1')
            break
          }
          event(
            'tool.updated',
            { kind: 'scheduled', toolCallId: 'tc-1', toolName: 'Read', input: { path: 'a' } },
            'turn-1'
          )
          send({
            id: 'permission',
            method: 'interaction/requestPermission',
            params: { sessionId, toolCallId: 'tc-1', toolName: 'Read', input: { path: 'a' } }
          })
          break
        case undefined:
          event(
            'tool.updated',
            { kind: 'result', toolCallId: 'tc-1', result: { ok: true } },
            'turn-1'
          )
          event('model.streaming', { kind: 'text_delta', delta: 'hello' }, 'turn-1')
          event('turn.completed', { resultType: 'success', response: 'hello' }, 'turn-1')
          break
        default:
          send({ id: frameId, result: {} })
      }
    },
    () => {
      throw new Error('Unexpected wire data')
    }
  )
  output.setEncoding('utf8').on('data', (chunk: string) => framer.feed(chunk))
  return {
    client,
    events,
    frames,
    send,
    event,
    close() {
      client.close()
      input.end()
      output.end()
    }
  }
}

describe('ZCode app-server bridge', () => {
  it('excludes bridged specs from ACP daemon relay and marks session MCP unsupported', () => {
    expect(acpSpecRelays(ZCODE_LAUNCH_SPEC)).toBe(false)
    expect(ZCODE_LAUNCH_SPEC.botToolsOff).toBeTruthy()
  })

  it('bridges model, thought level, permission mode, tools, and approvals without outbound jsonrpc', async () => {
    const f = fixture({ resumeMode: 'build' })
    try {
      const opened = await f.client.start({ cwd: '/workspace/demo', mcpServers: [] })
      expect(opened.response.models?.currentModelId).toBe(id)
      expect(f.frames.every((frame) => !('jsonrpc' in frame))).toBe(true)
      expect(opened.response.configOptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'model', category: 'model', currentValue: id }),
          expect.objectContaining({ id: 'mode', category: 'mode', currentValue: 'build' }),
          expect.objectContaining({
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'high'
          })
        ])
      )
      await expect(f.client.setModel('unknown/model')).rejects.toThrow('Unknown ZCode model')
      await f.client.setConfigOption('thought_level', 'max')
      expect(f.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/setThoughtLevel',
        params: { sessionId, thoughtLevel: 'max', persistAsWorkspaceLastUsed: false }
      })
      await f.client.setConfigOption('mode', 'edit')
      expect(f.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/setMode',
        params: { sessionId, mode: 'edit' }
      })
      await f.client.setModel(id)
      expect(f.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/setModel',
        params: {
          sessionId,
          model: { ...ref, options: { reasoningLevel: 'max' } },
          persistAsWorkspaceLastUsed: false
        }
      })
      expect(await f.client.prompt([{ type: 'text', text: 'test' }])).toMatchObject({
        stopReason: 'end_turn'
      })
      expect(f.frames).toContainEqual({ id: 'permission', result: { decision: 'allow' } })
      expect(f.events).toEqual([
        expect.objectContaining({
          kind: 'known',
          notification: expect.objectContaining({
            update: expect.objectContaining({
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-1',
              title: 'Read',
              status: 'pending'
            })
          })
        }),
        expect.objectContaining({
          kind: 'known',
          notification: expect.objectContaining({
            update: expect.objectContaining({
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc-1',
              status: 'completed'
            })
          })
        }),
        expect.objectContaining({
          kind: 'known',
          notification: expect.objectContaining({
            update: expect.objectContaining({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'hello' }
            })
          })
        })
      ])
    } finally {
      f.close()
    }
  })

  it('reports unknown mode when omitted on resume and rejects malformed turn completion', async () => {
    const f = fixture({ malformedCompletion: true })
    try {
      const opened = await f.client.start({ cwd: '/workspace/demo', mcpServers: [], sessionId })
      expect(opened.response.configOptions).toContainEqual(
        expect.objectContaining({ id: 'mode', category: 'mode', currentValue: 'unknown' })
      )
      await expect(f.client.prompt([{ type: 'text', text: 'test' }])).rejects.toThrow(
        'malformed turn completion'
      )
    } finally {
      f.close()
    }
  })

  it('cancels the forwarded host permission request and replies deny when ZCode aborts', async () => {
    let hostSignal: AbortSignal | undefined
    let resolveHostPermission!: () => void
    const permissionReachedHost = new Promise<void>((resolve) => {
      resolveHostPermission = resolve
    })
    let hostAbortedResolve!: () => void
    const hostAborted = new Promise<void>((resolve) => {
      hostAbortedResolve = resolve
    })
    const f = fixture({
      resumeMode: 'build',
      onPermission: (_req, context) => {
        hostSignal = context.signal
        context.signal.addEventListener('abort', () => hostAbortedResolve(), { once: true })
        resolveHostPermission()
        return new Promise(() => {})
      },
      onFrame: (frame, { send, event }) => {
        if (frame.method === 'session/send') {
          send({ id: frame.id, result: { accepted: true, turnId: 'turn-1' } })
          event('turn.started', { turnNumber: 1 }, 'turn-1')
          send({
            id: 'perm-abort',
            method: 'interaction/requestPermission',
            params: { sessionId, toolCallId: 'tc-1', toolName: 'Bash', input: { command: 'ls' } }
          })
          return true
        }
        if (frame.id === 'perm-abort') {
          event('turn.completed', { resultType: 'success', response: 'done' }, 'turn-1')
          return true
        }
        return false
      }
    })
    try {
      await f.client.start({ cwd: '/workspace/demo', mcpServers: [] })
      const promptPromise = f.client.prompt([{ type: 'text', text: 'test' }])
      await permissionReachedHost
      f.send({ method: '$/cancel_request', params: { requestId: 'perm-abort' } })
      await hostAborted
      expect(hostSignal?.aborted).toBe(true)
      expect(await promptPromise).toMatchObject({ stopReason: 'end_turn' })
      expect(f.frames).toContainEqual({ id: 'perm-abort', result: { decision: 'deny' } })
    } finally {
      f.close()
    }
  })

  it('waits for readiness on cancel and ignores stale stop failures after a successor turn starts', async () => {
    const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve))
    const deferred = () => {
      let resolve!: () => void
      const promise = new Promise<void>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }
    let sendCount = 0
    const send1Seen = deferred()
    const send2Seen = deferred()
    const send3Seen = deferred()
    const stop1Replied = deferred()
    const stop2Seen = deferred()
    let stop2FrameId: number | string | undefined
    const f = fixture({
      resumeMode: 'build',
      onFrame: (frame, { send, event }) => {
        if (frame.method === 'session/send') {
          sendCount += 1
          if (sendCount === 1) {
            send({ id: frame.id, result: { accepted: true, stateRevision: 1 } })
            send1Seen.resolve()
            return true
          }
          if (sendCount === 2) {
            send({ id: frame.id, result: { accepted: true, turnId: 'turn-2', stateRevision: 3 } })
            event('turn.started', { turnNumber: 2 }, 'turn-2')
            send2Seen.resolve()
            return true
          }
          send({ id: frame.id, result: { accepted: true, turnId: 'turn-3', stateRevision: 5 } })
          event('turn.started', { turnNumber: 3 }, 'turn-3')
          send3Seen.resolve()
          return true
        }
        if (frame.method === 'session/stop') {
          if (sendCount === 1) {
            send({ id: frame.id, result: {} })
            stop1Replied.resolve()
            return true
          }
          stop2FrameId = z.union([z.number(), z.string()]).parse(frame.id)
          stop2Seen.resolve()
          return true
        }
        return false
      }
    })
    try {
      await f.client.start({ cwd: '/workspace/demo', mcpServers: [] })

      // Turn 1: stopped before turn.started; bare session/stop reply must not release the turn yet.
      let turn1Settled = false
      const turn1 = f.client.prompt([{ type: 'text', text: 'first' }]).then((result) => {
        turn1Settled = true
        return result
      })
      await send1Seen.promise
      await f.client.cancel()
      await stop1Replied.promise
      await yieldTick()
      expect(turn1Settled).toBe(false)
      // Stale revision <= 1 is ignored; revision 2 ends the cancelled pre-turn prompt.
      f.send({
        method: 'state.updated',
        params: { sessionId, scope: 'session', reason: 'prompt_failed', revision: 1 }
      })
      await yieldTick()
      expect(turn1Settled).toBe(false)
      f.send({
        method: 'state.updated',
        params: { sessionId, scope: 'session', reason: 'prompt_failed', revision: 2 }
      })
      expect(await turn1).toMatchObject({ stopReason: 'cancelled' })

      // Turn 2: completes while session/stop is still in flight; stale stop error must not kill turn 3.
      const turn2 = f.client.prompt([{ type: 'text', text: 'second' }])
      await send2Seen.promise
      await f.client.cancel()
      await stop2Seen.promise
      f.event('turn.completed', { resultType: 'cancelled' }, 'turn-2')
      expect(await turn2).toMatchObject({ stopReason: 'cancelled' })

      const turn3 = f.client.prompt([{ type: 'text', text: 'third' }])
      await send3Seen.promise
      f.send({ id: stop2FrameId, error: { code: -32000, message: 'No active turn' } })
      await yieldTick()
      expect(f.client.closed).toBe(false)
      f.event('turn.completed', { resultType: 'success', response: 'third ok' }, 'turn-3')
      expect(await turn3).toMatchObject({ stopReason: 'end_turn' })
    } finally {
      f.close()
    }
  })
})
