import { expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'

// Gemini CLI fires BeforeTool before its ask_user dialog opens, then AfterTool once answered.
it('marks a Gemini ask_user BeforeTool as waiting and other tools as working', () => {
  const stateFor = (toolName: string, toolInput: Record<string, unknown>) =>
    normalizeHookPayload(
      createHookListenerState(),
      'gemini',
      {
        paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
        env: 'env-1',
        payload: JSON.stringify({
          session_id: 's1',
          transcript_path: '/tmp/s1.json',
          cwd: '/repo',
          hook_event_name: 'BeforeTool',
          timestamp: '2026-12-14T00:00:00.000Z',
          tool_name: toolName,
          tool_input: toolInput
        })
      },
      'env-1'
    )?.payload.state

  expect(
    stateFor('ask_user', {
      questions: [{ question: 'Which database?', header: 'DB', type: 'text' }]
    })
  ).toBe('waiting')
  expect(stateFor('run_shell_command', { command: 'ls' })).toBe('working')
})
