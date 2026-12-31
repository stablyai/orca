import { describe, expect, it } from 'vitest'
import { findPromptEcho } from './user-prompt-highlight'

describe('findPromptEcho', () => {
  it('spans the echo block down to the blank row', () => {
    const rows = [
      'old output',
      '',
      '> fix the flaky test in',
      '  the sidebar list',
      '',
      '⏺ Looking'
    ]
    expect(findPromptEcho(rows, 'fix the flaky test in the sidebar list')).toEqual({
      start: 2,
      height: 2
    })
  })

  it('matches a CJK prompt the agent wrapped mid-word', () => {
    const rows = ['❯ 터미널에서 내가 프롬프트 날렸을 때 프롬', '  프트의 색상을 녹색으로', '']
    expect(
      findPromptEcho(rows, '터미널에서 내가 프롬프트 날렸을 때 프롬프트의 색상을 녹색으로')
    ).toEqual({ start: 0, height: 2 })
  })

  it('picks the most recent echo of a repeated prompt', () => {
    const rows = ['> run tests', '', 'ok', '', '> run tests', '']
    expect(findPromptEcho(rows, 'run tests')).toEqual({ start: 4, height: 1 })
  })

  it('returns null for a blank prompt or no echo', () => {
    expect(findPromptEcho(['> hello'], '   ')).toBeNull()
    expect(findPromptEcho(['> hello'], 'goodbye')).toBeNull()
  })
})
