import { expect, it } from 'vitest'
import { omitPluginContext } from '#shared/plugins/contributions/plugin-context-notice'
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
    const escaped = line.replaceAll('[orca-context:', '\\u005borca-\\u0063ontext:')
    expect(omitPluginContext(escaped)).toBe(replay)
    const original = JSON.parse(line)
    expect(
      unhandledProviderFrameJournalItem(provider, kind, original.params ?? original)
    ).toBeNull()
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

it('drops private Claude progress output before replay, including nested JSON escapes', () => {
  const output = stdout.replace('[orca-context:', '\\u005borca-context:')
  const line = JSON.stringify({
    type: 'system',
    subtype: 'hook_progress',
    hook_event: 'SessionStart',
    stdout: output,
    output
  })
  const kept = JSON.parse(omitPluginContext(line))
  expect(kept.stdout).toContain('[orca-context:library:references]')
  expect(JSON.stringify(kept)).not.toContain('PRIVATE_NOTE')
})
