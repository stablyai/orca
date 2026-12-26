import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { MISTRAL_VIBE_ACP_DIALECT } from './mistral-vibe-dialect'

const SHELL = { kind: 'execute', _meta: { tool_name: 'bash', effect_kind: 'shell' } }
const text = (value: string) => [{ type: 'content', content: { type: 'text', text: value } }]

function vibeCall(toolCallId: string, start: Record<string, unknown>) {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: MISTRAL_VIBE_ACP_DIALECT })
  lane.openPrompt('p', 1)
  const send = (sessionUpdate: string, update: Record<string, unknown>) =>
    lane
      .notification(
        'session/update',
        { sessionId: 's', update: { sessionUpdate, toolCallId, ...update } },
        1
      )
      .flatMap((event) => ('body' in event ? [event.body] : []))
  send('tool_call', { status: 'in_progress', ...start })
  return (update: Record<string, unknown>) => send('tool_call_update', update)
}

it('keeps all the shell output Vibe streams in pieces', () => {
  const update = vibeCall('c1', { ...SHELL, rawInput: { command: 'make' } })
  update({ ...SHELL, status: 'in_progress', content: text('one\n') })
  update({ ...SHELL, status: 'in_progress', content: text('two\n') })
  // A stopped command ends without a rawOutput, so the pieces are the only copy.
  expect(update({ ...SHELL, status: 'failed' })).toMatchObject([
    { kind: 'tool-call', state: 'failed', output: { head: 'one\ntwo\n' } }
  ])
})

it('shows what an overwrite removed, which Vibe names only when the call ends', () => {
  const edit = { kind: 'edit', _meta: { tool_name: 'write_file' } }
  const content = [{ type: 'diff', path: '/w/a.txt', oldText: null, newText: 'after\n' }]
  const overwritten = vibeCall(
    'c2',
    edit
  )({
    ...edit,
    status: 'completed',
    content,
    rawOutput: { fileExisted: true, previousContent: 'before\n' }
  }).find((body) => body.kind === 'diff')
  expect(JSON.stringify(overwritten)).toContain('-before')
})
