import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { journalPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  capJournalToolOutput,
  withSavedCutOutput
} from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { constrainSavedHistoryItem } from './codex-history-saved-constraints'
import { retainedSize } from './codex-history-workspace'

const whole = `${'line of build output\n'.repeat(60_000)}done`

function savedCommand(output: string): AgentJournalRenderItem {
  return capJournalToolOutput(
    {
      itemId: 'cmd-1',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: {
        kind: 'tool-call',
        name: 'Bash',
        state: 'completed',
        exitCode: 0,
        input: { command: 'pnpm build', cwd: '/w' },
        output: journalPayload(output)
      }
    },
    undefined
  )
}

function observed(output: string): CodexThreadItem {
  return {
    type: 'commandExecution',
    id: 'cmd-1',
    command: 'pnpm build',
    cwd: '/w',
    status: 'completed',
    exitCode: 0,
    aggregatedOutput: output
  }
}

it('holds the saved cut copy in place of the whole output, and charges what it holds', () => {
  const saved = savedCommand(whole)
  const head = saved.body.kind === 'tool-call' ? saved.body.output!.head : ''
  const kept = constrainSavedHistoryItem(saved, observed(whole))
  expect(kept?.aggregatedOutput).toBe(head)
  // The whole output is about 1.2 MiB; what catch-up keeps is the journal's own cut string.
  expect(retainedSize(kept, saved)).toBeLessThan(4 * 1024)
  // A different output is never swapped for the saved copy, and is charged in full.
  const other = `${whole}!`
  const changed = constrainSavedHistoryItem(saved, observed(other))
  expect(changed?.aggregatedOutput).toBe(other)
  expect(retainedSize(changed, saved)).toBeGreaterThan(Buffer.byteLength(whole))
})

it('rebuilds an item from the cut copy with the saved payload, so nothing is rewritten', () => {
  const saved = savedCommand(whole)
  if (saved.body.kind !== 'tool-call') {
    throw new Error('saved item is not a tool call')
  }
  const rebuilt = { ...saved.body, output: journalPayload(saved.body.output!.head) }
  expect(withSavedCutOutput(rebuilt, saved)).toEqual(saved.body)
})

it('holds the saved cut copy of a failed MCP call, whose output is its error', () => {
  const saved = savedCommand(whole)
  const head = saved.body.kind === 'tool-call' ? saved.body.output!.head : ''
  const failed: CodexThreadItem = {
    type: 'mcpToolCall',
    id: 'cmd-1',
    status: 'completed',
    error: { message: whole }
  }
  const kept = constrainSavedHistoryItem(saved, failed)
  expect(kept?.error).toEqual({ message: head })
  expect(retainedSize(kept, saved)).toBeLessThan(4 * 1024)
})
