import { expect, it } from 'vitest'
import { notifySessionHistoryDeletion } from '../../../ai-vault/deletion/session-history-deletion'
import { pluginAgentHistory } from './plugin-agent-history'

it('does not share a pending history scan across a chat deletion', async () => {
  const pending = Promise.withResolvers<unknown>()
  const before = () => pending.promise
  const after = async () => ({ sessions: [] })
  const previous = pluginAgentHistory(before, before, null)
  notifySessionHistoryDeletion()
  const fresh = pluginAgentHistory(after, before, null)
  pending.resolve({
    sessions: [
      {
        agent: 'codex',
        sessionId: 'deleted',
        title: 'Old chat',
        cwd: null,
        branch: null,
        filePath: 'session.jsonl',
        codexHome: null,
        executionHostId: 'local',
        createdAt: null,
        updatedAt: null,
        modifiedAt: '2026-01-01T00:00:00Z',
        messageCount: 1,
        totalTokens: 0
      }
    ]
  })

  expect((await previous).sessions[0]?.sessionId).toBe('deleted')
  expect((await fresh).sessions).toEqual([])
  expect((await pluginAgentHistory(before, before, null)).sessions).toEqual([])
})
