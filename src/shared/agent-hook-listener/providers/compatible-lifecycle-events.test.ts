import { describe, expect, it } from 'vitest'

import { createHookListenerState } from '../listener-state'
import { extractPromptText } from '../prompt-fields'
import { normalizeCompatibleLifecycleEvent } from './compatible-lifecycle-events'

describe('normalizeCompatibleLifecycleEvent Notification prompt preservation', () => {
  it.each(['qoder', 'qoder-cn', 'codebuddy'] as const)(
    'preserves the cached user prompt when %s emits Notification hooks',
    (source) => {
      const state = createHookListenerState()
      const paneKey = `pane-${source}`
      const userPrompt = 'fix the login timeout bug'

      const started = normalizeCompatibleLifecycleEvent(
        source,
        state,
        'UserPromptSubmit',
        userPrompt,
        paneKey,
        { prompt: userPrompt }
      )
      expect(started?.state).toBe('working')
      expect(started?.prompt).toBe(userPrompt)

      const permissionPayload = {
        notification_type: 'permission_prompt',
        message: 'needs your permission to use Bash'
      }
      const waiting = normalizeCompatibleLifecycleEvent(
        source,
        state,
        'Notification',
        extractPromptText(permissionPayload).text,
        paneKey,
        permissionPayload
      )
      expect(waiting?.state).toBe('waiting')
      expect(waiting?.prompt).toBe(userPrompt)

      const idlePayload = {
        notification_type: 'idle_prompt',
        message: 'waiting for your input'
      }
      const done = normalizeCompatibleLifecycleEvent(
        source,
        state,
        'Notification',
        extractPromptText(idlePayload).text,
        paneKey,
        idlePayload
      )
      expect(done?.state).toBe('done')
      expect(done?.prompt).toBe(userPrompt)
    }
  )

  it('still updates the prompt on a new UserPromptSubmit after Notification', () => {
    const state = createHookListenerState()
    const paneKey = 'pane-qoder-next'

    normalizeCompatibleLifecycleEvent(
      'qoder',
      state,
      'UserPromptSubmit',
      'first task',
      paneKey,
      { prompt: 'first task' }
    )
    normalizeCompatibleLifecycleEvent(
      'qoder',
      state,
      'Notification',
      'needs your permission to use Bash',
      paneKey,
      { notification_type: 'permission_prompt', message: 'needs your permission to use Bash' }
    )
    const nextTurn = normalizeCompatibleLifecycleEvent(
      'qoder',
      state,
      'UserPromptSubmit',
      'second task',
      paneKey,
      { prompt: 'second task' }
    )
    expect(nextTurn?.state).toBe('working')
    expect(nextTurn?.prompt).toBe('second task')
  })
})
