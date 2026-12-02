import { describe, expect, it } from 'vitest'
import { getAgentResumeArgv } from '../../agent-launch/startup/agent-resume-argv'
import { extractAgentProviderSession } from '../../agent-session/lifecycle/agent-session-resume'
import { createHookListenerState } from '../listener-state'
import { normalizeCompatibleLifecycleEvent } from './compatible-lifecycle-events'

// killi posts Claude Code's hook payloads; its session_id is the name of the log `--resume` reopens.
const payload = { session_id: '1796219940-24270', cwd: '/repo', hook_event_name: 'Stop' }

describe('killi hooks', () => {
  it('resume the session the hooks named', () => {
    const session = extractAgentProviderSession('killi', payload)
    expect(session).toEqual({ key: 'session_id', id: '1796219940-24270' })
    expect(getAgentResumeArgv('killi', session!)).toEqual(['killi', '--resume', '1796219940-24270'])
  })

  it('let SessionStart, which follows the first prompt, leave the turn working', () => {
    const state = createHookListenerState()
    const event = (name: string, prompt = '') =>
      normalizeCompatibleLifecycleEvent('killi', state, name, prompt, 'tab-1:1', {
        ...payload,
        hook_event_name: name
      })
    expect(event('UserPromptSubmit', 'fix the test')?.state).toBe('working')
    expect(event('SessionStart')).toBeNull()
    expect(event('Stop')?.state).toBe('done')
  })
})
