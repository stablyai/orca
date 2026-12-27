import { describe, expect, it } from 'vitest'
import type { AgentSessionHistoryResult } from '#shared/agent-session/agent-session-wire'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { claudeBackgroundTaskIdentity } from '../../../../../claude/background-tasks/claude-background-task-identity'
import { backgroundTaskOutputPath } from './background-task-output-path'

const launched = (path: string) =>
  `Command running in background with ID: b1. Output is being written to: ${path}. You will be notified when it completes.`

const call = (head: string, callId = 'toolu_1', name = 'Bash') => ({
  body: {
    kind: 'tool-call',
    name,
    input: {},
    callId,
    state: 'completed',
    output: { head, byteLength: head.length, digest: '', truncated: false }
  }
})

const row = (task: Record<string, unknown>) => ({
  body: {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'background-task', kind: 'command', label: 'ping', taskId: 'b1', ...task }]
  }
})

/** One chat's journal, oldest first. */
function journal(...items: object[]) {
  const page = { ok: true, page: { items, hasOlder: false, window: {} } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only items' bodies and the paging fields given here.
  const result = page as unknown as AgentSessionHistoryResult
  return { history: async () => result, historyItem: async () => null }
}

describe('backgroundTaskOutputPath', () => {
  it("takes a running task's path from the call that launched it, not one that quotes it", async () => {
    const source = journal(
      call(launched('/tmp/claude/s/tasks/b1.output')),
      row({ state: 'working', parentToolUseId: 'toolu_1' }),
      call(launched('/tmp/other/tasks/b1.output'), 'toolu_2'),
      call(launched('/tmp/other/tasks/b1.output'), 'toolu_3', 'Read')
    )
    expect(await backgroundTaskOutputPath(source, 'chat-1', 'b1')).toBe(
      '/tmp/claude/s/tasks/b1.output'
    )
  })

  it('takes no path another call printed while the launch is not found', async () => {
    const source = journal(
      row({ state: 'working', parentToolUseId: 'toolu_1' }),
      call(launched('/tmp/other/tasks/b1.output'), 'toolu_2')
    )
    expect(await backgroundTaskOutputPath(source, 'chat-7', 'b1')).toBeNull()
  })

  it('follows a task id that a restarted Claude used again', async () => {
    const first = row({
      state: 'done',
      parentToolUseId: 'toolu_1',
      outputFile: '/s1/tasks/b1.output'
    })
    const second = row({ state: 'working', parentToolUseId: 'toolu_2' })
    const saved = new Map<string, object>([
      [agentJournalItemKey(claudeBackgroundTaskIdentity('b1')), first]
    ])
    const source = {
      ...journal(first, call(launched('/s2/tasks/b1.output'), 'toolu_2'), second),
      historyItem: async (_: string, itemId: string) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only the item's body.
        (saved.get(itemId) ?? null) as AgentJournalRenderItem | null
    }
    expect(await backgroundTaskOutputPath(source, 'chat-8', 'b1')).toBe('/s1/tasks/b1.output')
    saved.set(agentJournalItemKey(claudeBackgroundTaskIdentity('b1', 2)), second)
    expect(await backgroundTaskOutputPath(source, 'chat-8', 'b1')).toBe('/s2/tasks/b1.output')
  })

  it('finds a command that timed out into the background, which has no task row', async () => {
    const printed = 'Output is being written to: //host/share/\nbuilding\n'
    const moved =
      'Command did not complete within its 120s timeout and was moved to the background (ID: b1). Output is being written to: C:\\Temp\\claude\\s\\tasks\\b1.output. You will be notified when it completes.'
    expect(await backgroundTaskOutputPath(journal(call(printed + moved)), 'chat-2', 'b1')).toBe(
      'C:\\Temp\\claude\\s\\tasks\\b1.output'
    )
  })

  it("prefers a finished task's own path", async () => {
    const source = journal(
      call(launched('/tmp/claude/s/tasks/b1.output')),
      row({ state: 'done', parentToolUseId: 'toolu_1', outputFile: '/var/s/tasks/b1.output' })
    )
    expect(await backgroundTaskOutputPath(source, 'chat-3', 'b1')).toBe('/var/s/tasks/b1.output')
  })

  it('finds nothing for a task this chat never ran', async () => {
    const source = journal(
      call(launched('/tmp/claude/s/tasks/b1.output')),
      row({ state: 'working', parentToolUseId: 'toolu_1' })
    )
    expect(await backgroundTaskOutputPath(source, 'chat-4', 'b2')).toBeNull()
  })

  it('refuses a path that names another file or another computer', async () => {
    const other = journal(row({ state: 'done', outputFile: '/home/someone/.ssh/id_rsa' }))
    expect(await backgroundTaskOutputPath(other, 'chat-5', 'b1')).toBeNull()
    for (const path of ['//host/share/tasks/b1.output', '/\\host/share/tasks/b1.output']) {
      const remote = journal(call(launched(path)))
      expect(await backgroundTaskOutputPath(remote, `chat-6 ${path}`, 'b1')).toBeNull()
    }
  })
})
