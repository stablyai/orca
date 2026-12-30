import { describe, expect, test } from 'vitest'
import { evaluateAgentStateRules } from './agent-state-rules-engine'

const READY = '─ ready │'

function verdict(rows: string[]) {
  return evaluateAgentStateRules('hermes', { readScreenLines: () => rows })
}

const suggestion = '❯ Review the diff and list the risky parts  ⇥ Tab'

describe('Hermes prompt suggestion readiness', () => {
  test('a ghost suggestion with the ready row above is idle', () => {
    expect(verdict(['transcript', READY, suggestion])).toMatchObject({
      state: 'idle',
      strength: 'strong'
    })
  })

  test('a ghost suggestion with the bottom status bar is idle', () => {
    expect(verdict(['transcript', suggestion, READY])).toMatchObject({
      state: 'idle',
      strength: 'strong'
    })
  })

  test('a named profile and a skin glyph still read as idle', () => {
    expect(verdict([READY, 'reviewer ⚔ Review the diff  ⇥ Tab'])).toMatchObject({
      state: 'idle',
      strength: 'strong'
    })
  })

  test('an empty placeholder composer still reads as idle', () => {
    expect(verdict([READY, '❯ Ask me anything…'])).toMatchObject({
      state: 'idle',
      strength: 'strong'
    })
  })

  test('a real draft with the ready row above holds', () => {
    expect(verdict([READY, '❯ Review the diff and list the risky parts'])).toMatchObject({
      state: 'hold'
    })
  })

  test('a typed row with text after the hint holds', () => {
    expect(verdict([READY, '❯ Review the diff  ⇥ Tab more'])).toMatchObject({ state: 'hold' })
  })

  test('a busy turn holds even when the composer line ends in the hint', () => {
    expect(verdict(['─ working │', suggestion])).toMatchObject({ state: 'hold' })
  })

  test('the classic composer accepts no TUI ghost hint', () => {
    expect(
      verdict([
        '❯ Review the diff  ⇥ Tab',
        '/ commands · @ files · ! shell'
      ])
    ).toMatchObject({ state: 'hold' })
  })
})
