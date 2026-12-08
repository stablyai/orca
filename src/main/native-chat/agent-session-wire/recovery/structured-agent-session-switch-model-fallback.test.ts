import { expect, it } from 'vitest'
import type { AutomaticAccountSwitchCut } from '../../../providers/accounts/automatic-switch-adapter'
import {
  markAgentSessionModelFallback,
  type AgentSessionModelFallbackCommand
} from '../../../runtime/agent-session/records/agent-session-record-options'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { switchModelFallbackMarker } from './structured-agent-session-switch-model-fallback'

it('takes a saved fallback back once the store accepts writes again', async () => {
  let record = agentSessionRecordFixture({ sessionId: 'chat', options: { model: 'fable' } })
  let refuse = false
  const store = {
    updateRecord: async (_id: string, command: AgentSessionModelFallbackCommand) => {
      if (refuse) {
        throw new Error('SQLITE_FULL')
      }
      const next = markAgentSessionModelFallback(record, command)
      record = next ?? record
      return next
    }
  }
  const mark = switchModelFallbackMarker(
    store as never,
    () => 7,
    () => {}
  )
  const cut = { id: 'chat', record } as AutomaticAccountSwitchCut
  const fallback = { from: 'fable', to: 'opus', turnItemId: 'turn-1', at: 5 }

  expect(await mark(cut, fallback)).toBe(true)
  refuse = true
  expect(await mark(cut, fallback, true)).toBe(false)
  expect(record.modelFallback).toEqual(fallback)

  refuse = false
  await mark.settle()
  expect(record.modelFallback).toBeUndefined()
})
