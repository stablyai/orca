import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { DSH_ACP_DIALECT } from '../acp/acp-dialects/dsh-dialect'
import { DSH_OUTPUT_PLUGIN } from './dsh-output-plugin'

it('keeps transient text counts separate from committed per-step usage across prompts', () => {
  const session = { id: 'root' }
  const ctx = new EventEmitter()
  const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: DSH_ACP_DIALECT })
  const frames: string[] = []
  runInNewContext(DSH_OUTPUT_PLUGIN, {
    ctx,
    process: { stdout: { write: (line: string) => frames.push(line) } }
  })
  const drain = () =>
    frames.splice(0).flatMap((line) => {
      const { method, params } = JSON.parse(line)
      return lane.notification(method, params, 3000)
    })
  const emit = (type: string, seq: number, turn: number, step = 1, outputTokens?: number) => {
    ctx.emit('session/event', session, {
      type,
      seq,
      data: {
        turn,
        step,
        reason: { kind: 'completed' },
        usage: { outputTokens, cacheReadTokens: 5000 }
      }
    })
  }
  try {
    for (const turn of [1, 2]) {
      const id = String(turn)
      lane.openPrompt(id, 1000)
      emit('turn/start', 1, turn)
      emit('step/start', 2, turn)
      const stream = (frame: object) =>
        ctx.emit('agent/assistant-stream', {
          agent: { session },
          frame: { attemptId: id, turn, ...frame }
        })
      stream({ type: 'start' })
      stream({
        type: 'chunk',
        index: 0,
        time: 2000,
        chunk: { type: 'reasoning-delta', text: 'hidden' }
      })
      stream({ type: 'chunk', index: 1, time: 2500, chunk: { type: 'text-delta', text: 'abcd风' } })
      expect(frames.join('')).not.toMatch(/hidden|abcd/)
      expect(drain()).toEqual([
        { type: 'activity', text: '', outputSample: { at: 2500, count: 2, attempt: 0 } }
      ])
      emit('assistant/message', 3, turn, 1, 51)
      emit('assistant/message', 3, turn, 1, 51)
      emit('step/start', 4, turn, 2)
      emit('assistant/message', 5, turn, 2, turn === 1 ? 79 : undefined)
      emit('turn/end', 6, turn)
      drain()
      const end = lane
        .promptResult(id, { stopReason: 'end_turn' }, 5000)
        .find((e) => e.type === 'turn.end')
      expect(end?.outputTokens).toBe(turn === 1 ? 130 : undefined)
    }
  } finally {
    lane.dispose()
  }
})
