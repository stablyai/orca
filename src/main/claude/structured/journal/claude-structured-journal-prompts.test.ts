import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { ClaudeJournalPrompts } from './claude-structured-journal-prompts'

it("records an aborted SDK request as aborted: Orca can't tell a withdrawal from a Stop or exit", () => {
  const written: AgentJournalItemBody[] = []
  const prompts = new ClaudeJournalPrompts({
    sink: {
      appendItem: (_identity, body) => written.push(body),
      appendTombstone: () => {},
      publish: () => {}
    },
    turnScope: () => ({ kind: 'thread' })
  })
  prompts.handle({
    type: 'prompt',
    sessionId: 's',
    prompt: {
      requestId: 'r',
      promptKey: 'r',
      toolUseId: 'tool',
      toolName: 'Bash',
      kind: 'approval',
      input: { command: 'ls' },
      suggestions: [],
      questionIds: [],
      settle: () => {}
    }
  })

  prompts.cancel('r')

  expect(written.at(-1)).toMatchObject({
    kind: 'approval',
    resolution: { state: 'cancelled', cancelCause: 'aborted' }
  })
})
