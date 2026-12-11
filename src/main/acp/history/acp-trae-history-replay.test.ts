import { describe, expect, it } from 'vitest'
import { AcpLoadHistory, acpHistoryTurns } from './acp-history-replay'
import { acpAdoptedRecordIds } from './acp-history-turn-matching'
import { projectTraeHistoryFrame } from '../../trae/trae-history-projection'

const SESSION = 'trae-session-1'

function notification(sessionUpdate: string, extra: Record<string, unknown> = {}) {
  return { sessionId: SESSION, update: { sessionUpdate, ...extra } }
}

describe('TRAE history replay', () => {
  it('projects oversized historical tool output before bounding the replay', () => {
    const history = new AcpLoadHistory(SESSION, undefined)
    history.setHistoryProjection(projectTraeHistoryFrame)
    history.keep(
      'session/update',
      notification('tool_call', {
        toolCallId: 'tool-1',
        title: 'Read archived output',
        status: 'completed',
        rawInput: { command: 'x'.repeat(1024) },
        rawOutput: 'y'.repeat(1024)
      })
    )
    const [frame] = history.frames() ?? []
    expect(frame?.params).toMatchObject({
      update: {
        rawOutput: 'Full historical tool output is retained in the TRAE CLI session log.'
      }
    })
    expect(JSON.stringify(frame?.params)).not.toContain('y'.repeat(64))
    expect(JSON.stringify(frame?.params)).not.toContain('x'.repeat(280))
  })

  it('keeps the opening reply when TRAE replays it before the user message', () => {
    const frames = [
      {
        method: 'session/update',
        params: notification('agent_message_chunk', {
          content: { type: 'text', text: 'Opening recorded reply.' }
        })
      },
      {
        method: 'session/update',
        params: notification('user_message_chunk', {
          messageId: 'saved-user-message',
          content: { type: 'text', text: 'Read the saved result.' }
        })
      },
      {
        method: 'session/update',
        params: notification('agent_message_chunk', {
          content: { type: 'text', text: 'Recovered final answer.' }
        })
      }
    ]
    const turns = acpHistoryTurns(frames, 'user-message-id', () => {}, true)
    expect(turns).toHaveLength(1)
    expect(turns[0]?.user.blocks).toEqual([{ type: 'text', text: 'Read the saved result.' }])
    expect(turns[0]?.observations).toHaveLength(2)
    expect(turns[0]?.observations[0]).toMatchObject({ method: 'session/update' })
  })

  it('covers imported rows with segment-qualified turn and item identities', () => {
    expect(
      acpAdoptedRecordIds(
        ['user-0'],
        { agent: 'trae', providerSessionId: 'trae-session-1' },
        'turn-0'
      )
    ).toEqual(
      expect.arrayContaining([
        'user-0',
        'trae-session-1:turn-0:user-0',
        'turn-0:user-0',
        'turn-lifecycle:trae-session-1:turn-0'
      ])
    )
  })
})
