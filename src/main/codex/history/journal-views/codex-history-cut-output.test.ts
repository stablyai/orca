import { assert, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { chat, turn } from '../../structured/threads/codex-thread-catch-up-contract-test-fixture'
import { journalPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  capJournalToolOutput,
  withSavedCutOutput
} from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
import { codexItemBody } from '../../structured/items/codex-structured-item-translation'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { constrainSavedHistoryItem } from './codex-history-saved-constraints'
import { pullRequestsOpenedBy } from '../../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { capHistoryToolOutput } from './codex-history-item-values'
import { projectCodexHistoryItem } from './codex-history-projection'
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

it('holds the saved cut copy in place of the whole output, and charges what it holds', async () => {
  const saved = savedCommand(whole)
  const head = saved.body.kind === 'tool-call' ? saved.body.output!.head : ''
  const check = async (text: string) => {
    const item = await capHistoryToolOutput(observed(text), saved, () => {})
    assert(item)
    return constrainSavedHistoryItem(saved, item)
  }
  const kept = await check(whole)
  expect(kept?.aggregatedOutput).toBe(head)
  // The whole output is about 1.2 MiB; what catch-up keeps is the journal's own cut string.
  expect(retainedSize(kept, saved)).toBeLessThan(4 * 1024)
  // A new result must not replace the recorded identity of a completed call.
  expect(await check(`${whole}!`)).toBeNull()
})

it('rebuilds an item from the cut copy with the saved payload, so nothing is rewritten', () => {
  const saved = savedCommand(whole)
  if (saved.body.kind !== 'tool-call') {
    throw new Error('saved item is not a tool call')
  }
  const rebuilt = { ...saved.body, output: journalPayload(saved.body.output!.head) }
  expect(withSavedCutOutput(rebuilt, saved)).toEqual(saved.body)
})

it('holds the saved cut copy of a failed MCP call, whose output is its error', async () => {
  const saved = savedCommand(whole)
  const head = saved.body.kind === 'tool-call' ? saved.body.output!.head : ''
  const failed: CodexThreadItem = {
    type: 'mcpToolCall',
    id: 'cmd-1',
    status: 'completed',
    error: { message: whole }
  }
  const source = await capHistoryToolOutput(failed, saved, () => {})
  assert(source)
  const kept = constrainSavedHistoryItem(saved, source)
  expect(kept?.error).toEqual({ message: head })
  expect(retainedSize(kept, saved)).toBeLessThan(4 * 1024)
})

it('holds the saved cut copy of a helper result, and rebuilds the saved output from it', () => {
  const helperCall = (message: string): CodexThreadItem => ({
    type: 'collabAgentToolCall',
    id: 'cmd-1',
    tool: 'wait',
    status: 'completed',
    prompt: null,
    receiverThreadIds: ['helper-1'],
    agentsStates: { 'helper-1': { status: 'completed', message } }
  })
  const rebuilt = codexItemBody(helperCall(whole))
  if (rebuilt?.kind !== 'tool-call') {
    throw new Error('helper call is not a tool call')
  }
  const saved = capJournalToolOutput(
    { itemId: 'cmd-1', revision: 1, sequence: 1, observedAt: 0, body: rebuilt },
    undefined
  )
  const kept = constrainSavedHistoryItem(saved, helperCall(whole))
  expect(retainedSize(kept, saved)).toBeLessThan(4 * 1024)
  const again = codexItemBody(kept!)
  expect(again && withSavedCutOutput(again, saved)).toEqual(saved.body)
})

it('keeps the saved cut copy of any tool rebuilt whole, so an unchanged row is never revised', () => {
  // A wait on several helpers is rebuilt whole: its parts aren't held as the cut copy.
  const helpers = (message: string): CodexThreadItem => ({
    type: 'collabAgentToolCall',
    id: 'cmd-1',
    tool: 'wait',
    status: 'completed',
    prompt: null,
    receiverThreadIds: ['helper-1', 'helper-2'],
    agentsStates: {
      'helper-1': { status: 'completed', message },
      'helper-2': { status: 'completed', message }
    }
  })
  const rebuilt = codexItemBody(helpers(whole))
  if (rebuilt?.kind !== 'tool-call') {
    throw new Error('helper call is not a tool call')
  }
  const saved = capJournalToolOutput(
    { itemId: 'cmd-1', revision: 1, sequence: 1, observedAt: 0, body: rebuilt },
    undefined
  )
  expect(withSavedCutOutput(rebuilt, saved)).toEqual(saved.body)
  // A different output is still a change.
  const other = codexItemBody(helpers(`${whole}!`))
  expect(other && withSavedCutOutput(other, saved)).not.toEqual(saved.body)
})

it('keeps the conversation and whole output identity across a large tool result and reopen', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const first = turn(0)
  assert(Array.isArray(first.items))
  const [user, reply] = first.items
  const output = `${'a'.repeat(256 * 1024 - 1)}🌊${'b'.repeat(16 * 1024 * 1024)}end`
  const duplicate = { ...observed(output) }
  delete duplicate.status
  await c.open([
    { ...first, items: [user, duplicate, observed(output), duplicate, reply] },
    turn(1)
  ])
  await c.reopen()
  const different = output.replace('🌊', '🌑')
  await c.open([{ ...first, items: [user, observed(different), reply] }, turn(1)])
  expect(await c.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    'user:ask 1',
    'assistant:answer 1'
  ])
  const tool = (await readTestJournalItems(c.journal)).find(({ body }) => body.kind === 'tool-call')
  expect(tool?.revision).toBe(1)
  expect(tool?.body).toMatchObject({
    output: {
      truncated: true,
      byteLength: 17_039_366,
      digest: '047b861892ce2bef672ed29507de8b25423c6ffd75ea54029a914f4ed420fa78'
    }
  })
})

it('does not attribute a PR from the preview when another URL was cut from the middle', async () => {
  const command = 'gh pr create'
  const url = 'https://github.com/example/project/pull/'
  const evidence = async (middle: string) => {
    const output = `allocating${'x'.repeat(256 * 1024 - 11)}\r\n${middle}\n${'y'.repeat(100_000)}\r\n${url}42`
    const item = await capHistoryToolOutput({ ...observed(output), command }, null, () => {})
    assert(typeof item?.prActionOutput === 'string')
    const body = projectCodexHistoryItem(item)
    assert(body?.kind === 'tool-call')
    return {
      opened: pullRequestsOpenedBy(command, item.prActionOutput).map((pr) => pr.number),
      incomplete: Boolean(body.incompletePrEvidence)
    }
  }
  expect(await evidence(`${url}41`)).toEqual({ opened: [], incomplete: true })
  const repeated = `https://gitlab.com/example/project/-/merge_requests/1\n${url}42/files\n`
  expect(await evidence(repeated.repeat(2_000))).toEqual({ opened: [42], incomplete: false })
})
