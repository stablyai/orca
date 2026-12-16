import { describe, expect, it } from 'vitest'
import { backgroundTaskBlocks } from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import { CUSTOM_ACP_DIALECT } from './custom-acp-dialect'

const METHOD = '_evot/background_tasks'

const shell = (status: string, extra: Record<string, unknown> = {}) => ({
  taskId: 'task-12',
  kind: 'shell',
  status,
  label: 'slow build',
  command: 'cargo build',
  origin: 'agent',
  startedAtMs: 1000,
  outputPath: '/tmp/task-12.txt',
  ...extra
})
const timer = (status: string) => ({
  taskId: 'task-14',
  kind: 'timer',
  status,
  label: '10m timer · check the build',
  command: '10m timer',
  origin: 'agent',
  startedAtMs: 2000,
  prompt: 'check the build',
  nextFireAtMs: 602000
})

function lane(): AcpTimelineTranslator {
  return new AcpTimelineTranslator({ sessionId: 'root', dialect: CUSTOM_ACP_DIALECT })
}

function blocks(
  translator: AcpTimelineTranslator,
  tasks: unknown[],
  sessionId = 'root'
): NativeChatBackgroundTaskBlock[] {
  return translator
    .notification(METHOD, { sessionId, tasks }, 5)
    .flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'message'
        ? backgroundTaskBlocks(event.body.blocks)
        : []
    )
}

describe('evot background tasks on a custom ACP agent', () => {
  it('lists running shells and timers between turns, then settles them', () => {
    const translator = lane()
    expect(blocks(translator, [shell('running'), timer('running')])).toEqual([
      expect.objectContaining({
        taskId: 'task-12',
        kind: 'command',
        state: 'working',
        label: 'slow build',
        outputFile: '/tmp/task-12.txt',
        startedAt: 1000
      }),
      expect.objectContaining({
        taskId: 'task-14',
        kind: 'monitor',
        state: 'monitoring',
        label: '10m timer · check the build'
      })
    ])
    expect(translator.backgroundTasks.runningIds).toEqual(['task-12', 'task-14'])

    const [failed, stopped] = blocks(translator, [
      shell('failed', { exitCode: 2 }),
      timer('killed')
    ])
    expect(failed).toMatchObject({ state: 'blocked', error: 'Exited with code 2' })
    expect(stopped).toMatchObject({ state: 'idle' })
    expect(translator.backgroundTasks.runningIds).toEqual([])
  })

  it('treats a running task the list no longer has as gone', () => {
    const translator = lane()
    blocks(translator, [shell('running'), timer('running')])
    const settled = blocks(translator, [timer('running')])
    expect(settled).toEqual([
      expect.objectContaining({ taskId: 'task-14', state: 'monitoring' }),
      expect.objectContaining({ taskId: 'task-12', state: 'unverifiable' })
    ])
    expect(translator.backgroundTasks.runningIds).toEqual(['task-14'])
  })

  it("ignores another session's list and malformed lists", () => {
    const translator = lane()
    blocks(translator, [shell('running')])
    expect(blocks(translator, [], 'other')).toEqual([])
    expect(translator.notification(METHOD, { tasks: 'none' }, 5)).toEqual([])
    // A malformed row is not known to have ended, so the list settles nothing it lacks.
    expect(blocks(translator, [{ taskId: 'task-99' }])).toEqual([])
    expect(translator.backgroundTasks.runningIds).toEqual(['task-12'])
  })

  it('leaves other extension notifications to generic handling', () => {
    expect(CUSTOM_ACP_DIALECT.notification?.('_other/thing', {}, 1)).toBeUndefined()
  })
})

describe('evot background task stop', () => {
  const stop = CUSTOM_ACP_DIALECT.backgroundTaskStop!
  const initialized = (meta?: Record<string, unknown>) =>
    ({
      protocolVersion: 1,
      agentCapabilities: meta ? { _meta: meta } : {}
    }) as InitializeResponse

  it('is probed only for an agent that announces it', () => {
    expect(stop.supported?.(initialized({ 'evot/backgroundTasks': {} }))).toBe(true)
    expect(stop.supported?.(initialized())).toBe(false)
  })

  it('requests a stop by session and task, and reads the reply', () => {
    expect(stop.request('root', 'task-12')).toEqual({
      method: '_evot/background_tasks/stop',
      params: { sessionId: 'root', taskId: 'task-12' }
    })
    expect(stop.response({ stopped: true }, 'task-12')).toBe('killed')
    expect(stop.response({ stopped: false }, 'task-12')).toBe('gone')
    expect(() => stop.response({}, 'task-12')).toThrow()
    expect(stop.lacksRoute(new AcpAgentError(-32601, 'Method not found'))).toBe(true)
    expect(stop.lacksRoute(new AcpAgentError(-32602, 'Invalid params'))).toBe(false)
  })
})
