import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { CODEX_COMMAND_APPROVAL_METHOD } from '../prompts/codex-prompt-registry'
import { MAX_CODEX_PENDING_PROMPTS } from './codex-structured-journal-limits'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

function promptRig() {
  const rows = new Map<string, AgentJournalItemBody>()
  const translator = createCodexJournalTranslator({
    sink: {
      appendItem: (identity, body) => rows.set(agentJournalItemKey(identity), body),
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const send = (method: string, params: Record<string, unknown>): void => {
    translator.handle({ type: 'notification', sessionId: 's', threadId: 't', method, params })
  }
  send('turn/started', { threadId: 't', turn: { id: 'turn-a' } })
  translator.handle({
    type: 'prompt',
    sessionId: 's',
    threadId: 't',
    method: CODEX_COMMAND_APPROVAL_METHOD,
    params: { threadId: 't', turnId: 'turn-a', itemId: 'cmd', command: 'ls' },
    codexItemId: 'cmd',
    promptKey: 'p1'
  })
  const promptKey = [...rows].find(([, body]) => body.kind === 'approval')?.[0]
  if (!promptKey) {
    throw new Error('approval card was not journaled')
  }
  const resolution = () => {
    const body = rows.get(promptKey)
    return body?.kind === 'approval' ? body.resolution : null
  }
  return { translator, send, promptKey, resolution }
}

it('records why Codex settled an unanswered card', () => {
  const ended = promptRig()
  ended.send('turn/completed', { threadId: 't', turn: { id: 'turn-a', status: 'completed' } })
  expect(ended.resolution()).toMatchObject({ state: 'cancelled', cancelCause: 'turnEnded' })

  const dismissed = promptRig()
  dismissed.translator.cancelPrompt(dismissed.promptKey)
  expect(dismissed.resolution()).toMatchObject({ state: 'cancelled', cancelCause: 'dismissed' })

  const exited = promptRig()
  exited.translator.handle({ type: 'ended', sessionId: 's', reason: 'exit' })
  expect(exited.resolution()).toMatchObject({ state: 'cancelled', cancelCause: 'agentEnded' })

  const crowded = promptRig()
  for (let index = 0; index < MAX_CODEX_PENDING_PROMPTS; index += 1) {
    crowded.translator.handle({
      type: 'prompt',
      sessionId: 's',
      threadId: 't',
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { threadId: 't', turnId: 'turn-a', itemId: `cmd-${index}`, command: 'ls' },
      codexItemId: `cmd-${index}`,
      promptKey: `p-${index}`
    })
  }
  expect(crowded.resolution()).toMatchObject({ state: 'cancelled', cancelCause: 'superseded' })
})
