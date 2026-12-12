import { expect, it } from 'vitest'
import { omitPluginContext } from './plugin-context-notice'
import { unhandledProviderFrameJournalItem } from './unhandled-provider-frame'

const marked = '[orca-context:library:references]\nPRIVATE_NOTE'
const stdout = JSON.stringify({
  hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: marked }
})
const frames = [
  {
    provider: 'claude',
    kind: 'message:system:hook_response',
    frame: {
      type: 'system',
      subtype: 'hook_response',
      outcome: 'success',
      hook_event: 'SessionStart',
      stdout,
      output: stdout
    }
  },
  {
    provider: 'codex',
    kind: 'notification:hook/completed',
    frame: {
      method: 'hook/completed',
      params: {
        run: {
          eventName: 'userPromptSubmit',
          status: 'completed',
          entries: [{ kind: 'context', text: marked }]
        }
      }
    }
  }
]

it.each(frames)(
  'keeps the $provider marker but drops the private hook context before relay replay',
  ({ provider, kind, frame }) => {
    const line = JSON.stringify(frame)
    const replay = omitPluginContext(line)
    expect(replay).not.toContain('PRIVATE_NOTE')
    const decoded = JSON.parse(replay)
    const row = unhandledProviderFrameJournalItem(provider, kind, decoded.params ?? decoded)
    expect(row?.body).toEqual({
      kind: 'status',
      presentation: 'plugin-context:library:references',
      text: 'Context added · library'
    })
    const other = line.replaceAll('[orca-context:library:references]', 'unmarked')
    expect(omitPluginContext(other)).toBe(other)
  }
)
