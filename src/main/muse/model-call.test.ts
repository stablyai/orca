import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { museModelCallCapture } from './model-call'

it.skipIf(process.platform === 'win32')(
  'keeps Muse routing and live settings without copying conversation or provider data into transport',
  async () => {
    const result = await runProcess({
      program: '/bin/sh',
      args: ['-c', [...museModelCallCapture, 'printf %s "$payload"'].join('\n')],
      env: {
        PATH: '/usr/bin:/bin',
        ORCA_MUSE_MODEL_CALL: '1',
        ORCA_AGENT_HOOK_PORT: '1',
        ORCA_AGENT_HOOK_TOKEN: 'synthetic',
        ORCA_PANE_KEY: 'pane'
      },
      input: JSON.stringify({
        hook_event_name: 'PreLLMCall',
        session_id: 's1',
        turn_id: 't1',
        model: 'muse-spark-1.3',
        messages: [
          { model: 'nested', content: 'private', options: { 'meta.reasoning.effort': 'high' } }
        ],
        tools: [{ name: 'private' }],
        options: { 'meta.reasoning.effort': 'low', extra: 'private' }
      }),
      timeoutMs: 5000
    })
    expect(JSON.parse(result.stdout)).toEqual({
      hook_event_name: 'PreLLMCall',
      session_id: 's1',
      turn_id: 't1',
      model: 'muse-spark-1.3',
      options: { 'meta.reasoning.effort': 'low' }
    })
  }
)
