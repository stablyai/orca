import { expect, it } from 'vitest'
import { createHookListenerState } from '../listener-state'
import { normalizeCompatibleLifecycleEvent } from './compatible-lifecycle-events'

it('classifies a later permission prompt from this event, not a finished AskUserQuestion', () => {
  const state = createHookListenerState()
  normalizeCompatibleLifecycleEvent('codebuddy', state, 'PostToolUse', '', 'pane', {
    tool_name: 'AskUserQuestion',
    tool_response: 'Red'
  })
  expect(
    normalizeCompatibleLifecycleEvent('codebuddy', state, 'Notification', '', 'pane', {
      notification_type: 'permission_prompt',
      message: 'needs your permission to use Bash'
    })?.waitKind
  ).toBe('approval')

  const question = createHookListenerState()
  expect(
    normalizeCompatibleLifecycleEvent('codebuddy', question, 'Notification', '', 'pane', {
      notification_type: 'permission_prompt',
      message: 'needs your permission to use AskUserQuestion'
    })?.waitKind
  ).toBe('question')
})
