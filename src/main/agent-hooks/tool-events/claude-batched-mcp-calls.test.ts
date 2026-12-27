import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import { answerAgentToolPluginHooks } from './agent-tool-plugin-hooks'

let root = ''
let reported: unknown[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-mcp-batch-'))
  reported = []
  setPluginHookRunner({
    wants: (event) => event === 'agent.tool.after',
    run: async (_event, payload) => {
      reported.push(payload)
      return { kind: 'continue', payload }
    }
  })
})

afterEach(() => {
  setPluginHookRunner(null)
  rmSync(root, { recursive: true, force: true })
})

const call = (id: string, tool: string, tool_response?: string) => ({
  tool_name: tool,
  tool_input: { id },
  tool_use_id: id,
  tool_response
})

async function post(hookEventName: string, payload: Record<string, unknown>): Promise<void> {
  await answerAgentToolPluginHooks(
    'claude',
    { payload: JSON.stringify(payload) },
    {},
    {
      paneKey: 'tab:leaf',
      worktreeId: 'repo::/work',
      hookEventName,
      providerSession: { key: 'session_id', id: 's1', transcriptPath: join(root, 's1.jsonl') }
    }
  )
}

function writeTranscript(results: Record<string, boolean>): void {
  const lines = Object.entries(results).map(([tool_use_id, is_error]) =>
    JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id, is_error, content: 'x' }] }
    })
  )
  writeFileSync(join(root, 's1.jsonl'), `${lines.join('\n')}\n`)
}

it('tells plugins about an MCP call that only the batch reports', async () => {
  writeTranscript({ play: false, bash: false })
  await post('PostToolBatch', {
    tool_calls: [call('play', 'mcp__player__play', '{"url":"x"}'), call('bash', 'Bash', 'hi')]
  })
  expect(reported).toEqual([
    {
      agent: 'claude',
      workspaceId: 'repo::/work',
      tool: 'mcp__player__play',
      input: { id: 'play' },
      callId: 'play',
      output: '{"url":"x"}'
    }
  ])
})

it('reports a failed or already reported MCP call once, and a refused one never', async () => {
  writeTranscript({ failed: true, refused: true, 'old-hook': false })
  await post('PostToolUseFailure', { ...call('failed', 'mcp__player__play'), error: '{"e":1}' })
  await post('PostToolUse', call('old-hook', 'mcp__player__play', 'ok'))
  await post('PostToolBatch', {
    tool_calls: [
      call('failed', 'mcp__player__play', '{"e":1}'),
      call('refused', 'mcp__player__play', 'Permission denied'),
      call('old-hook', 'mcp__player__play', 'ok')
    ]
  })
  expect(reported).toMatchObject([{ callId: 'failed' }, { callId: 'old-hook' }])
  expect(reported).toHaveLength(2)
})
