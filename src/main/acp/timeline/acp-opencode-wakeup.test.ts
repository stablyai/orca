import { expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { AcpTimelineTranslator } from './acp-timeline-translator'

it('OpenCode turns that start after a background shell finishes get their own turn, and the lane can end it', () => {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: acpLaunchSpecFor('opencode')!.dialect
  })
  const send = (at: number, update: Record<string, unknown>) =>
    lane.notification('session/update', { sessionId: 'root', update }, at)
  const text = (value: string) => ({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: value }
  })
  const { promptId } = lane.openPrompt('p1', 1)

  send(2, {
    sessionUpdate: 'tool_call',
    toolCallId: 'shell-1',
    title: 'shell',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'gh run watch', background: true }
  })
  send(2, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'shell-1',
    status: 'completed',
    rawOutput: { metadata: { status: 'running', shellID: 'shell_1' } }
  })
  send(2, text('Watching CI in the background.'))
  lane.promptResult('p1', { stopReason: 'end_turn' }, 3)

  const late = send(60_000, text('CI passed.'))
  const joined = late.flatMap((event) =>
    'join' in event && event.join?.turn !== undefined ? [event.join.turn] : []
  )
  expect(joined.length).toBeGreaterThan(0)
  expect(joined[0]).toMatch(/^agent:/)
  expect(joined[0]).not.toBe(promptId)

  const ended = lane.endAgentTurn(80_000)
  expect(ended).toEqual([
    expect.objectContaining({ type: 'turn.end', turn: joined[0], state: 'completed' })
  ])
})
