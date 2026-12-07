import { describe, expect, it } from 'vitest'
import { AcpSubagents } from './acp-subagents'

describe('AcpSubagents', () => {
  it('re-pins reply placement to the new turn when a subagent restarts under the same id', () => {
    const subagents = new AcpSubagents()
    subagents.translate(
      [{ id: 'child-1', state: 'working', restart: true }],
      { thread: 'root', turn: 'turn-1' },
      1
    )
    const firstReplies = subagents.translate(
      [{ id: 'child-1', state: 'completed', result: 'First run answer' }],
      { thread: 'root', turn: 'turn-1' },
      2
    )
    expect(firstReplies).toEqual([
      expect.objectContaining({
        type: 'item.update',
        join: { thread: 'root', turn: 'turn-1' }
      })
    ])

    subagents.translate(
      [{ id: 'child-1', state: 'working', restart: true }],
      { thread: 'root', turn: 'turn-2' },
      3
    )
    const secondReplies = subagents.translate(
      [{ id: 'child-1', state: 'completed', result: 'Second run answer' }],
      { thread: 'root', turn: 'turn-2' },
      4
    )
    expect(secondReplies).toEqual([
      expect.objectContaining({
        type: 'item.update',
        join: { thread: 'root', turn: 'turn-2' }
      })
    ])
  })

  it('drops conflicting late terminal evidence once a subagent has already ended', () => {
    const subagents = new AcpSubagents()
    subagents.translate(
      [{ id: 'child-1', state: 'working', restart: true }],
      { thread: 'root', turn: 'turn-1' },
      1
    )
    subagents.reconcile('child-1', 'stopped', 'root', 2)
    const lateReplies = subagents.translate(
      [{ id: 'child-1', state: 'completed', reply: 'Late completion', result: 'Late completion' }],
      { thread: 'root', turn: 'turn-1' },
      3
    )
    expect(lateReplies).toEqual([])
    const ended = subagents.drainEvidence().filter((edge) => edge.type === 'ended')
    expect(ended).toHaveLength(1)
    expect(ended[0]).toMatchObject({ type: 'ended', outcome: 'cancelled' })
  })

  it('still emits same-state terminal enrichment after completion', () => {
    const subagents = new AcpSubagents()
    subagents.translate(
      [{ id: 'child-1', state: 'working', restart: true }],
      { thread: 'root', turn: 'turn-1' },
      1
    )
    subagents.translate(
      [{ id: 'child-1', state: 'completed' }],
      { thread: 'root', turn: 'turn-1' },
      2
    )
    subagents.translate(
      [{ id: 'child-1', state: 'completed', reply: 'Final summary' }],
      { thread: 'root', turn: 'turn-1' },
      3
    )
    const ended = subagents.drainEvidence().filter((edge) => edge.type === 'ended')
    expect(ended).toHaveLength(2)
    expect(ended[1]).toMatchObject({
      type: 'ended',
      outcome: 'succeeded',
      lastMessage: 'Final summary'
    })
  })
})
