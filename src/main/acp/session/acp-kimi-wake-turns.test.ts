import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import type * as AwakeClockModule from '../../power/awake-clock'
import type { AwakeClock } from '../../power/awake-clock'
import {
  publishSystemResume,
  publishSystemSuspend,
  subscribeSystemPowerLifecycle
} from '../../power/system-power-lifecycle'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { interruptAcpTurn } from '../turns/acp-structured-stop'
import { isAcpReadySession } from './children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

let activeAwakeClock: AwakeClock | null = null
let unsubscribePower: (() => void) | null = null

vi.mock('../../power/awake-clock', async (importOriginal) => {
  const actual = await importOriginal<typeof AwakeClockModule>()
  const getSystemAwakeClock = (): AwakeClock => {
    if (!activeAwakeClock) {
      const clock = actual.createAwakeClock()
      activeAwakeClock = clock
      unsubscribePower = subscribeSystemPowerLifecycle({
        onSuspend: () => clock.suspend(),
        onResume: () => clock.resume()
      })
    }
    return activeAwakeClock
  }
  return {
    ...actual,
    getSystemAwakeClock,
    awakeNow: () => getSystemAwakeClock().now()
  }
})

const TextStep = z.object({
  resolution: z.object({
    identity: z.object({ recordId: z.string() }),
    body: z.object({
      kind: z.literal('message'),
      blocks: z.tuple([z.object({ text: z.string() })])
    })
  })
})

beforeEach(() => {
  // The quiet timer and busy retries fire only when a case advances them.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(async () => {
  unsubscribePower?.()
  unsubscribePower = null
  activeAwakeClock = null
  vi.useRealTimers()
  await removeScriptedAcpRunFolders()
})

/** A chat whose first prompt has settled, so what it streams next is its own turn. */
async function wakeRun(spec: AcpLaunchSpec = KIMI_LAUNCH_SPEC) {
  const { session, agent, steps } = await acquireScriptedAcpRun({ toolFree: false, spec })
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  const { lane, turns } = session
  let busy = false
  agent.on('session/prompt', (frame) =>
    busy
      ? agent.fail(frame, -32600, 'busy', { code: 'turn.agent_busy' })
      : agent.reply(frame, { stopReason: 'end_turn' })
  )
  const update = async (body: Record<string, unknown>) => {
    agent.notify('session/update', { sessionId: 'agent-1', update: body })
    await tick()
  }
  const chunk = (sessionUpdate: string, messageId: string, text: string) =>
    update({ sessionUpdate, messageId, content: { type: 'text', text } })
  const send = async (clientMessageId: string) => {
    const prompt = [{ type: 'text' as const, text: clientMessageId }]
    turns.dispatch({ clientMessageId, prompt, requestedAt: 1 }, 'steer')
    await tick()
  }
  const startBackgroundCall = async (toolCallId: string) => {
    const call = { title: 'Bash', kind: 'execute', status: 'in_progress' }
    const rawInput = { command: 'sleep 60' }
    await update({ sessionUpdate: 'tool_call', toolCallId, ...call, rawInput })
  }
  await send('p1')
  busy = true
  return {
    session,
    lane,
    send,
    steps,
    update,
    startBackgroundCall,
    say: (text: string) => chunk('agent_message_chunk', 'msg_2_1', text),
    think: (block: number, text: string) =>
      chunk('agent_thought_chunk', `thought_2_1_${block}`, text),
    usage: () => update({ sessionUpdate: 'usage_update', used: 5, size: 100 }),
    /** The last saved text of each message row. */
    rows: () => {
      lane.flush()
      const rows: Record<string, string> = {}
      for (const step of steps) {
        const saved = TextStep.safeParse(step).data?.resolution
        if (saved) {
          const id = /\["([^"]*)"/.exec(decodeURIComponent(saved.identity.recordId))?.[1]
          rows[id ?? ''] = saved.body.blocks[0].text
        }
      }
      return rows
    }
  }
}

it('keeps all of a reply that sends refused as busy cut into, each part in its own row', async () => {
  const { say, send, rows } = await wakeRun()
  await say('The tests finished: ')
  await say('3 of them ')
  await send('p2')
  await say('FAILED, ')
  await say('see ')
  await send('p3')
  await say('log.')

  expect(rows()).toMatchObject({
    msg_2_1: 'The tests finished: 3 of them ',
    'msg_2_1#2': 'FAILED, see ',
    'msg_2_1#3': 'log.'
  })
})

it('drops what still arrives of a message after a Stop', async () => {
  const { session, lane, say, rows } = await wakeRun()
  await say('The tests ')
  interruptAcpTurn(session, 'stop')
  await say('finished.')

  expect(rows()).toMatchObject({ msg_2_1: 'The tests ' })
  expect(JSON.stringify(rows())).not.toContain('finished.')
  expect(lane.openTurnId).toBeNull()
})

it("ends Kimi's own turn, and its settled tasks, on the usage report Kimi closes each turn with", async () => {
  const { lane, say, think, startBackgroundCall, usage, rows } = await wakeRun()
  const { backgroundTasks } = lane.translator
  await usage()
  expect(lane.openTurnId).toBeNull()

  await think(1, 'It ')
  await think(2, 'is done.')
  await say('Finished.')
  await startBackgroundCall('2:next')
  expect(lane.openTurnId).not.toBeNull()
  await usage()
  expect(lane.openTurnId).toBeNull()
  expect(backgroundTasks.runningIds).toEqual(['2:next'])

  // A report from before this turn can come late; the thought it cuts into goes on in a turn.
  await think(3, ' Really.')
  expect(lane.openTurnId).not.toBeNull()
  await usage()
  expect(lane.openTurnId).toBeNull()
  expect(backgroundTasks.runningIds).toEqual([])
  expect(rows()).toMatchObject({
    msg_2_1: 'Finished.',
    thought_2_1: 'It is done.',
    'thought_2_1#2': ' Really.'
  })
})

it('keeps the late failure of a DSH call still running when its self-started turn ends', async () => {
  const { lane, steps, update, startBackgroundCall } = await wakeRun(DSH_LAUNCH_SPEC)
  await startBackgroundCall('call-1')
  vi.advanceTimersByTime(119_999)
  expect(lane.openTurnId).not.toBeNull()
  vi.advanceTimersByTime(1)
  expect(lane.openTurnId).toBeNull()

  await update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: 'failed',
    content: [{ type: 'content', content: { type: 'text', text: 'late error' } }]
  })
  lane.flush()
  expect(steps.at(-1)).toMatchObject({
    resolution: {
      body: {
        blocks: [
          { type: 'text', text: 'late error' },
          { type: 'background-task', taskId: 'call-1', state: 'blocked', error: 'late error' }
        ]
      }
    }
  })
})

it('does not extend the quiet timer when the host wall clock steps forward while awake', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
    now: 1_000_000
  })
  const { lane, say } = await wakeRun()
  await say('Done.')
  expect(lane.openTurnId).not.toBeNull()

  vi.advanceTimersByTime(10_000)
  vi.setSystemTime(Date.now() + 5_000)
  vi.advanceTimersByTime(10_000)

  expect(lane.openTurnId).toBeNull()
})

it('excludes host sleep from an unprompted Kimi turn duration closed by usage_update after wake', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
    now: 1_000_000
  })
  const { lane, say, usage, steps } = await wakeRun()
  await say('Done.')
  vi.advanceTimersByTime(3_000)
  await say('!')
  vi.advanceTimersByTime(19_000)

  publishSystemSuspend()
  try {
    vi.setSystemTime(Date.now() + 3_600_000)
  } finally {
    publishSystemResume()
  }

  // Quiet expiry right after wake detects the sleep and keeps the pre-sleep turn open.
  vi.advanceTimersByTime(1_000)
  expect(lane.openTurnId).not.toBeNull()

  // Kimi closes the kept-open turn on its live usage update 2s later.
  vi.advanceTimersByTime(2_000)
  await usage()
  expect(lane.openTurnId).toBeNull()

  const endedTurn = steps.findLast(
    (step) =>
      'resolution' in step &&
      step.resolution.kind === 'timeline-settlement' &&
      step.resolution.ending !== undefined
  )
  expect(endedTurn).toMatchObject({
    resolution: {
      kind: 'timeline-settlement',
      ending: {
        end: {
          state: 'completed',
          outcome: 'success',
          durationMs: 25_000
        }
      }
    }
  })
})
