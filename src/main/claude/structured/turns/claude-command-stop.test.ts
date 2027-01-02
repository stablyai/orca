import { expect, it } from 'vitest'
import type { DecodedClaudeTask } from '../../child-work/claude-child-work-evidence'
import type { ClaudeSession } from '../claude-structured-session-state'
import { stopClaudeCommand } from './claude-structured-control-actions'

function chat() {
  const stopped: string[] = []
  const task = (kind: DecodedClaudeTask['kind'], toolUseId: string) => ({ kind, toolUseId })
  const live = new Map([
    ['task-first', task('command', 'call-first')],
    ['task-named', task('command', 'call-named')],
    ['task-agent', task('agent', 'call-agent')]
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopping a command reads only these fields.
  const session = {
    fence: 3,
    acquisitionGeneration: 'generation-1',
    childWork: { live, taskInvocations: new Map() },
    connection: { stopTask: async (taskId: string) => void stopped.push(taskId) }
  } as unknown as ClaudeSession
  const sessions = new Map([['chat', session]])
  const stop = (callId: string, fence = 3) =>
    stopClaudeCommand(sessions, { sessionId: 'chat', fence, callId }, undefined)
  return { stop, stopped }
}

it('ends the named command and no other Claude task', async () => {
  const { stop, stopped } = chat()
  expect(await stop('call-named')).toEqual({ cancelled: true })
  expect(stopped).toEqual(['task-named'])
})

it('ends nothing for a finished call, a subagent or an older process', async () => {
  const { stop, stopped } = chat()
  expect(await stop('call-finished')).toEqual({ cancelled: false })
  expect(await stop('call-agent')).toEqual({ cancelled: false })
  expect(await stop('call-named', 2)).toEqual({ cancelled: false })
  expect(stopped).toEqual([])
})
