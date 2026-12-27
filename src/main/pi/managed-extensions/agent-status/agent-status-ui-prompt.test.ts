import { describe, expect, it, vi } from 'vitest'
import {
  createAgentStatusExtensionHarness,
  type HookContext
} from './agent-status-extension-test-harness'

async function busyPiWorker() {
  const harness = createAgentStatusExtensionHarness({ kind: 'pi' })
  let draft = ''
  let onInput: (data: string) => unknown = () => undefined
  const ctx: HookContext = {
    ui: {
      getEditorText: () => draft,
      onTerminalInput: (handler) => {
        onInput = handler
        return () => {}
      }
    }
  }
  await harness.callHook('session_start', { reason: 'startup' }, ctx)
  await harness.callHook('agent_start', {}, ctx)
  await harness.callHook('tool_execution_start', { toolName: 'bash', args: {} }, ctx)
  const posted = (): Record<string, unknown>[] =>
    harness.fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)).payload)
  await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('tool_execution_start'))
  // Pi runs input listeners before its editor applies the key; Enter then clears the draft.
  const type = (text: string): void => {
    for (const key of text) {
      onInput(key)
      draft = key === '\r' ? '' : draft + key
    }
  }
  return { harness, ctx, posted, type }
}

describe('Pi UI prompt status', () => {
  it('keeps a worker busy behind a custom screen its person opened', async () => {
    const { harness, ctx, posted, type } = await busyPiWorker()
    type('/ps\r')
    await harness.callHook('ui_prompt_start', { reason: 'ui_prompt', kind: 'custom' }, ctx)
    await harness.callHook('tool_execution_end', { toolName: 'bash' }, ctx)
    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('tool_execution_end'))
    expect(posted().map((payload) => payload.hook_event_name)).not.toContain('ui_prompt_start')
    expect(posted().at(-1)?.ui_prompt_active).toBeUndefined()
  })

  it.each(['also check the logs', '/p', '/ps\rq'])(
    'reports a question the running tool asks after the person typed %j',
    async (typed) => {
      const { harness, ctx, posted, type } = await busyPiWorker()
      type(typed)
      await harness.callHook('ui_prompt_start', { reason: 'ui_prompt', kind: 'custom' }, ctx)
      await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('ui_prompt_start'))
    }
  )

  it('reports a question asked after the person sent a message that starts with a path', async () => {
    const { harness, ctx, posted, type } = await busyPiWorker()
    type('/Users/me/app.log has the error\r')
    await harness.callHook('input', { source: 'interactive', streamingBehavior: 'steer' }, ctx)
    await harness.callHook('ui_prompt_start', { reason: 'ui_prompt', kind: 'custom' }, ctx)
    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('ui_prompt_start'))
  })

  it('reports a question asked by a later agent step after a slash command', async () => {
    const { harness, ctx, posted, type } = await busyPiWorker()
    type('/ps\r')
    await harness.callHook('tool_execution_start', { toolName: 'ask', args: {} }, ctx)
    await harness.callHook('ui_prompt_start', { reason: 'ui_prompt', kind: 'custom' }, ctx)
    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('ui_prompt_start'))
  })

  it('reports a question asked after the screen a slash command opened has closed', async () => {
    const { harness, ctx, posted, type } = await busyPiWorker()
    type('/ps\r')
    await harness.callHook('ui_prompt_start', { reason: 'ui_prompt', kind: 'custom' }, ctx)
    await harness.callHook('ui_prompt_end', { reason: 'ui_prompt', kind: 'custom' }, ctx)
    await harness.callHook('ui_prompt_start', { reason: 'ui_prompt', kind: 'custom' }, ctx)
    await vi.waitFor(() => expect(posted().at(-1)?.hook_event_name).toBe('ui_prompt_start'))
  })
})
