import { expect, it } from 'vitest'
import { submittedPromptDigest } from '../../../../shared/agent-hook-listener/submitted-prompt-digest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'

function pendingPrompts() {
  const correlation = new AgentPromptRequestCorrelation()
  const register = (requestId: string, prompt = requestId) =>
    correlation.register(
      'pty',
      {
        generation: 1,
        requestId,
        baselineWorkingSequence: 0,
        baselineExplicitWorkingStartedAt: null
      },
      prompt
    )
  const start = (at: number, prompt?: string) =>
    correlation.observeHookStart('pty', 1, at, submittedPromptDigest(prompt))
  const hook = (requestId: string, workingStartedAt: number, requirePromptMatch = false) =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, null, {
      kind: 'hook',
      workingStartedAt,
      requirePromptMatch
    })
  const title = (requestId: string, workingSequence: number) =>
    correlation.acceptTurnStart('pty', 1, requestId, 0, null, {
      kind: 'lifecycle',
      workingSequence
    })
  return { correlation, register, start, hook, title }
}

it('reserves one hook per queued prompt even when the earlier receipt is replayed last', () => {
  const { register, start, hook } = pendingPrompts()
  register('plain')
  register('watched')
  start(10, 'plain')
  expect(hook('watched', 10)).toBe(false)
  start(20, 'watched')
  expect(hook('watched', 20)).toBe(true)
  expect(hook('plain', 20)).toBe(true)
})

it('does not let an earlier unresolved send claim a later prompt after it goes idle', () => {
  const { register, start, hook } = pendingPrompts()
  register('unobserved')
  start(10, 'later')
  register('later')
  expect(hook('unobserved', 10, true)).toBe(false)
  expect(hook('later', 10, true)).toBe(true)
})

it('reserves a matching live hook and its later working title for the same receipt', () => {
  const { correlation, register, start, hook, title } = pendingPrompts()
  register('missing')
  register('observed')
  start(10, 'observed')
  expect(hook('observed', 10)).toBe(true)
  correlation.pairTitle('pty', 1, 1, 10)
  expect(title('missing', 1)).toBe(false)
  expect(title('missing', 2)).toBe(true)
})

it.each(['same', 'different'])(
  'a hook cannot confirm a second send after that title settled the first (%s prompt)',
  (prompt) => {
    const { register, start, hook, title } = pendingPrompts()
    register('first', 'same')
    register('second', prompt)
    expect(title('first', 1)).toBe(true)
    start(10, prompt)
    expect(hook('second', 10, true)).toBe(false)
    start(20, prompt)
    expect(hook('second', 20, true)).toBe(true)
  }
)

it('keeps the oldest live request first when legacy hooks lack a digest', () => {
  const { register, start, hook } = pendingPrompts()
  register('first')
  register('second')
  start(10)
  start(20)
  expect(hook('second', 20)).toBe(false)
  expect(hook('first', 20)).toBe(true)
  expect(hook('second', 20)).toBe(false)
  start(30)
  expect(hook('second', 30)).toBe(true)
})
