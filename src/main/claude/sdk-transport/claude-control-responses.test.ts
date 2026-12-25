import { expect, it } from 'vitest'
import { readClaudeControlResponses } from './claude-control-responses'

const controlResponse = (requestId: string, response: unknown): string =>
  JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', request_id: requestId, response }
  })

it('reads the control response behind terminal escapes a Command printed before Claude started', () => {
  const settled: string[] = []
  const stdout = [
    // A shell function colors the tab and sets its title, then starts Claude, whose first reply ends that line.
    `\u001b]6;1;bg;red;brightness;13\u0007\u001b]0;claude\u0007${controlResponse('init', {
      models: [{ value: 'opus', title: '\u001b[1mbold\u001b[0m' }]
    })}`,
    `\u001b[0mnot json ${controlResponse('ignored', {})}`
  ].join('\n')

  const responses = readClaudeControlResponses(stdout, (id) => settled.push(id))

  expect(settled).toEqual(['init'])
  expect([...responses]).toEqual([
    ['init', { models: [{ value: 'opus', title: '\u001b[1mbold\u001b[0m' }] }]
  ])
})
