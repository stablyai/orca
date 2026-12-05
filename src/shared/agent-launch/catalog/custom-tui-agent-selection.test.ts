import { describe, expect, it } from 'vitest'
import {
  describeCustomTuiAgents,
  findCustomTuiAgent
} from './custom-tui-agent-selection'
import type { CustomTuiAgent } from './custom-tui-agents'

const entries: CustomTuiAgent[] = [
  { id: 'wrapper-doubao', name: '形态B wrapper', agent: 'doubao', command: 'node a.mjs' },
  { id: 'other', name: 'Other', agent: 'claude', command: 'node b.mjs' }
]

describe('findCustomTuiAgent', () => {
  it('matches an exact id', () => {
    expect(findCustomTuiAgent(entries, 'wrapper-doubao')?.command).toBe('node a.mjs')
  })

  it('matches an exact display name', () => {
    expect(findCustomTuiAgent(entries, '形态B wrapper')?.id).toBe('wrapper-doubao')
  })

  it('matches case-insensitively when nothing else matches', () => {
    expect(findCustomTuiAgent(entries, 'WRAPPER-DOUBAO')?.id).toBe('wrapper-doubao')
    expect(findCustomTuiAgent(entries, 'other')?.id).toBe('other')
  })

  it('prefers an exact id over another entry\'s name', () => {
    const ambiguous: CustomTuiAgent[] = [
      { id: 'other', name: 'wrapper-doubao', agent: 'claude', command: 'node b.mjs' },
      { id: 'wrapper-doubao', name: 'Wrapper', agent: 'doubao', command: 'node a.mjs' }
    ]
    expect(findCustomTuiAgent(ambiguous, 'wrapper-doubao')?.command).toBe('node a.mjs')
  })

  it('refuses an ambiguous name instead of picking one', () => {
    const ambiguous: CustomTuiAgent[] = [
      { id: 'a', name: 'same', agent: 'claude', command: 'node a.mjs' },
      { id: 'b', name: 'same', agent: 'doubao', command: 'node b.mjs' }
    ]
    expect(findCustomTuiAgent(ambiguous, 'same')).toBeUndefined()
  })

  it('refuses an unknown selector and an empty one', () => {
    expect(findCustomTuiAgent(entries, 'not-configured')).toBeUndefined()
    expect(findCustomTuiAgent(entries, '   ')).toBeUndefined()
  })
})

describe('describeCustomTuiAgents', () => {
  it('lists every configured entry for a refusal message', () => {
    expect(describeCustomTuiAgents(entries)).toBe(
      'wrapper-doubao (形态B wrapper), other (Other)'
    )
  })

  it('is empty when nothing is configured', () => {
    expect(describeCustomTuiAgents([])).toBe('')
  })
})
