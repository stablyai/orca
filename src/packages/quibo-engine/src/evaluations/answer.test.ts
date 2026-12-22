import { expect, it } from 'vitest'
import type { RequirementVerdict } from '../contracts'
import { parseAnswer, scoreOf } from './answer'

const requirement = (verdict: string) => ({ requirement: 'R', verdict, evidence: 'a.ts' })

it('keeps only the agreed fields of the answer, as clean text', () => {
  const said = `\`\`\`json
    {"score": 1, "summary": " All\\u0000 done ", "requirements": [
      {"requirement": "Say \\u001b[31mhello", "verdict": "met", "evidence": "<b>a.ts</b>", "score": 9},
      {"requirement": "Say goodbye", "verdict": "cannot-tell"}
    ]}
    \`\`\``

  expect(parseAnswer(said)).toEqual({
    summary: 'All done',
    requirements: [
      { requirement: 'Say [31mhello', verdict: 'met', evidence: '<b>a.ts</b>' },
      { requirement: 'Say goodbye', verdict: 'cannot-tell', evidence: '' }
    ]
  })
})

it.each([
  ['prose', 'It follows the ticket very well: 100%'],
  ['a cut answer', '{"summary": "s", "requirements": [{"requirement": "R"'],
  ['an unknown verdict', JSON.stringify({ summary: 's', requirements: [requirement('mostly')] })],
  ['a missing list', JSON.stringify({ summary: 's', score: 1 })],
  ['an empty summary', JSON.stringify({ summary: ' ', requirements: [requirement('met')] })]
])('refuses %s', (_, said) => {
  expect(() => parseAnswer(said)).toThrow()
})

it('scores what could be told, and nothing when none could', () => {
  const score = (...verdicts: RequirementVerdict[]) =>
    scoreOf(verdicts.map((verdict) => ({ ...requirement(''), verdict })))

  expect(score('met', 'partly', 'not-met', 'met')).toBe(0.625)
  expect(score('met', 'cannot-tell', 'not-met')).toBe(0.5)
  expect(score('not-met')).toBe(0)
  expect(score('cannot-tell')).toBeNull()
  expect(score()).toBeNull()
})
