import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { AcpSessionRuntime } from '../acp/protocol/acp-session-runtime'
import { acpConnectionProtocolOptions } from '../acp/launch/acp-client-info'
import { ZCODE_LAUNCH_SPEC } from './zcode-acp-launch-spec'
import { createIncrementalNdjsonFramer } from '../../shared/json-stream/main-process-ndjson-framer'

const ref = { providerId: 'account:bigmodel-individual-coding-plan', modelId: 'GLM-5.4' }
const id = `${ref.providerId}/${ref.modelId}`
const sessionId = 'test-session'

function fixture(options: { resumeMode?: string; denyPermission?: boolean } = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const frames: Record<string, unknown>[] = []
  const events: unknown[] = []
  const client = new AcpSessionRuntime(input, output, {
    ...acpConnectionProtocolOptions(ZCODE_LAUNCH_SPEC),
    onPermission: () => ({
      outcome: {
        outcome: 'selected',
        optionId: options.denyPermission ? 'deny' : 'allow'
      }
    })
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
                  mode: { current: options.resumeMode ?? 'build' },
                  model: {
                    current: ref,
                    available: [{ ref, label: 'GLM 5.4', reasoning: { defaultLevel: 'high' } }]
                  }
                }
              }
            }
          })
          break
        case 'session/send':
          send({ id: frameId, result: { accepted: true, turnId: 'turn-1' } })
          event('turn.started', { turnNumber: 1, input: 'test' }, 'turn-1')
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
    close() {
      client.close()
      input.end()
      output.end()
    }
  }
}

describe('ZCode app-server bridge', () => {
  it('enforces build mode, omits outbound jsonrpc, ignores stdout noise, and bridges tools and approvals', async () => {
    const f = fixture()
    try {
      const opened = await f.client.start({ cwd: '/workspace/demo', mcpServers: [] })
      expect(opened.response.models?.currentModelId).toBe(id)
      expect(f.frames.every((frame) => !('jsonrpc' in frame))).toBe(true)
      expect(f.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/create',
        params: {
          workspace: { workspaceKey: '/workspace/demo', workspacePath: '/workspace/demo' },
          persistence: 'deferred',
          mode: 'build',
          titleGenerationEnabled: false
        }
      })
      await expect(f.client.setModel('unknown/model')).rejects.toThrow('Unknown ZCode model')
      await f.client.setModel(id)
      expect(f.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/setModel',
        params: { sessionId, model: { ...ref, options: { reasoningLevel: 'high' } } }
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

  it('preserves saved plan mode on resume and downgrades yolo mode to build', async () => {
    const planSession = fixture({ resumeMode: 'plan' })
    try {
      await planSession.client.start({
        cwd: '/workspace/demo',
        mcpServers: [],
        sessionId
      })
      expect(planSession.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/resume',
        params: {
          sessionId,
          workspace: { workspaceKey: '/workspace/demo', workspacePath: '/workspace/demo' }
        }
      })
      expect(planSession.frames.some((frame) => frame.method === 'session/setMode')).toBe(false)
    } finally {
      planSession.close()
    }

    const yoloSession = fixture({ resumeMode: 'yolo' })
    try {
      await yoloSession.client.start({
        cwd: '/workspace/demo',
        mcpServers: [],
        sessionId
      })
      expect(yoloSession.frames).toContainEqual({
        id: expect.any(Number),
        method: 'session/setMode',
        params: { sessionId, mode: 'build' }
      })
    } finally {
      yoloSession.close()
    }
  })
})
