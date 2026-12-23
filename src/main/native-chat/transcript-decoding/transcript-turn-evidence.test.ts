import { expect, it } from 'vitest'
import { nativeChatLineDecoderForAgent } from './transcript-line-decoder-for-agent'
import { nativeChatTurnEvidenceObserverForAgent } from './transcript-turn-evidence'

function readTurn(agent: 'claude' | 'codex', records: object[]) {
  const decode = nativeChatLineDecoderForAgent(agent)!
  const observer = nativeChatTurnEvidenceObserverForAgent(agent)!
  const offsets: number[] = []
  for (let offset = records.length - 1; offset >= 0; offset--) {
    const line = JSON.stringify(records[offset])
    const id = String(offset)
    const message = decode(line, id)
    observer.observe(line, id, offset, message)
    if (message) {
      offsets.unshift(offset)
    }
  }
  return observer.result(offsets)
}

it('does not certify a failed turn as a completed reply', () => {
  const claudeFailure = {
    type: 'assistant',
    isApiErrorMessage: true,
    message: {
      role: 'assistant',
      model: '<synthetic>',
      stop_reason: 'stop_sequence',
      content: [{ type: 'text', text: "You've hit your session limit" }]
    }
  }
  expect(readTurn('claude', [claudeFailure])).toBeUndefined()
  const codexEvent = (type: string, fields: object = {}) => ({
    type: 'event_msg',
    payload: { type, turn_id: 'turn-1', ...fields }
  })
  const progress = codexEvent('agent_message', { message: 'I will check the logs.' })
  const failure = codexEvent('task_complete', { error: { message: 'Usage limit exceeded' } })
  expect(readTurn('codex', [progress, failure])).toBeUndefined()
})
