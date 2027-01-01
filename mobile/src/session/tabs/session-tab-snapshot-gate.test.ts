import { describe, expect, it } from 'vitest'
import { holdLeavingTab, releaseLeavingTab, waitsForLeavingTab } from './leaving-tab-hold'
import { keepChatsHostCannotRead } from './session-tab-snapshot-gate'

const chat = { id: 'agent-session:a', type: 'agent-session', isActive: true }
const terminal = { id: 't1', type: 'terminal', isActive: false }
const frame = (tabs: (typeof chat)[], agentSessionsUnverifiable?: true) => ({
  publicationEpoch: 'renderer:1',
  snapshotVersion: 2,
  tabs,
  ...(agentSessionsUnverifiable ? { agentSessionsUnverifiable } : {})
})

describe('keepChatsHostCannotRead', () => {
  it('never reads a host that cannot see its chats as closing them', () => {
    const activeTerminal = { ...terminal, isActive: true }
    expect(keepChatsHostCannotRead(frame([activeTerminal], true), [chat, terminal])).toEqual([
      { ...chat, isActive: false },
      activeTerminal
    ])
    expect(keepChatsHostCannotRead(frame([], true), [terminal])).toEqual([])
    expect(keepChatsHostCannotRead(frame([terminal]), [chat, terminal])).toEqual([terminal])
  })
})

describe('waitsForLeavingTab', () => {
  it('owes the newest list, whatever order the lists came in, and none once a newer one was applied', () => {
    const applied: string[] = []
    const arrives = (name: string, tabs: { id: string }[], snapshotVersion: number, epoch = 'a') =>
      waitsForLeavingTab(
        'scope',
        { tabs, snapshotVersion, publicationEpoch: epoch },
        name.startsWith('stream'),
        (streamed) => applied.push(`${name}${streamed ? ' streamed' : ''}`)
      )

    holdLeavingTab('scope', 't1')
    expect(arrives('stream 5', [], 5)).toBe(true)
    expect(arrives('list 6', [], 6)).toBe(true)
    expect(arrives('list 4', [], 4)).toBe(true)
    releaseLeavingTab('scope', 't1')
    expect(applied.splice(0)).toEqual(['list 6 streamed'])

    holdLeavingTab('scope', 't1')
    arrives('list 7', [], 7)
    expect(arrives('list 8', [terminal], 8)).toBe(false)
    releaseLeavingTab('scope', 't1')
    expect(applied).toEqual([])

    holdLeavingTab('scope', 't1')
    arrives('list 9', [], 9)
    arrives('restarted 1', [], 1, 'b')
    releaseLeavingTab('scope', 't1')
    expect(applied).toEqual(['restarted 1'])
  })
})
