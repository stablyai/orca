import { describe, expect, it } from 'vitest'
import { parseCodemSessionContent } from './session-scanner-codem-parser'

const FILE = {
  path: '/home/dev/.codem/sessions/d451a7674a741edd/f6b9ca2926084213bfb3851e35700c9e.jsonl',
  mtimeMs: 1_700_000_000_000,
  modifiedAt: '2026-01-01T00:01:00.000Z'
}

// Captured from CodeM 0.1.295 (`codem -p` in a scratch folder), trimmed to one turn with one tool.
const RECORDS = [
  {
    cwd: '/tmp/codem-scan-probe',
    model: 'codem-router/deepseek-v4.1-flash',
    session_id: 'f6b9ca2926084213bfb3851e35700c9e',
    started_at: '2026-12-25T11:12:44.628971135+08:00',
    type: 'header'
  },
  { kind: 'agent_experiments', record_seq: 2, type: 'governance_event' },
  {
    at: '2026-12-25T11:12:44.930953164+08:00',
    content: 'read note.txt and tell me its content',
    record_seq: 7,
    type: 'user_message'
  },
  { at: '2026-12-25T11:12:45.0Z', model: 'codem-router/deepseek-v4.1-flash', type: 'turn_request' },
  {
    at: '2026-12-25T11:12:47.096864284+08:00',
    cache_creation: 0,
    cache_read: 0,
    input_tokens: 17635,
    output_tokens: 135,
    type: 'usage'
  },
  {
    at: '2026-12-25T11:12:46.843568019+08:00',
    text: '先找到 `note.txt` 并读取它的内容。',
    type: 'assistant_text'
  },
  {
    at: '2026-12-25T11:12:47.096844018+08:00',
    id: 'call_00_ieh7lzm12si45ait5cnxypa6',
    input: { pattern: '**/note.txt' },
    name: 'glob',
    type: 'tool_call'
  },
  {
    at: '2026-12-25T11:12:47.100591185+08:00',
    content: 'note.txt',
    id: 'call_00_ieh7lzm12si45ait5cnxypa6',
    status: 'completed',
    type: 'tool_result'
  },
  { at: '2026-12-25T11:12:47.100736483+08:00', stop_reason: 'ToolUse', type: 'turn_end' },
  // Bookkeeping a session list must not count as conversation.
  { blocked: false, event_name: 'UserPromptSubmit', type: 'hook_execution' },
  {
    at: '2026-12-25T11:12:50.0Z',
    files: [{ snapshotKind: 'created', path: 'done.txt' }],
    label: 'Turn 0 - 1 files',
    type: 'checkpoint'
  },
  { hash_prefix: 'abc', path: '/tmp/codem-scan-probe/note.txt', type: 'file_read' }
]

describe('parseCodemSessionContent', () => {
  it('reads one JSONL session: header, user job, assistant text and tool calls', () => {
    const session = parseCodemSessionContent(
      FILE,
      RECORDS.map((record) => JSON.stringify(record)).join('\n'),
      'linux'
    )
    expect(session).not.toBeNull()
    expect(session?.agent).toBe('codem')
    expect(session?.id).toContain('f6b9ca2926084213bfb3851e35700c9e')
    expect(session?.cwd).toBe('/tmp/codem-scan-probe')
    expect(session?.model).toBe('codem-router/deepseek-v4.1-flash')
    expect(session?.title).toBe('read note.txt and tell me its content')
    expect(session?.messageCount).toBe(2)
    expect(session?.totalTokens).toBe(17635 + 135)
    expect(session?.previewMessages.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'read note.txt and tell me its content' },
      { role: 'assistant', text: '先找到 `note.txt` 并读取它的内容。' },
      { role: 'tool', text: 'glob' }
    ])
  })

  it('keeps a session readable when records are malformed, truncated or bookkeeping-only', () => {
    const content = [
      JSON.stringify({
        type: 'header',
        cwd: '/repo',
        session_id: 'x',
        started_at: '2026-12-25T00:00:00Z'
      }),
      '{not json',
      JSON.stringify({ type: 'assistant_text', at: '2026-12-25T00:00:01Z', text: '' }),
      JSON.stringify({ type: 'tool_call', at: '2026-12-25T00:00:02Z' }),
      // A whitespace-only job counts as one message but seeds neither a title nor a preview row.
      JSON.stringify({ type: 'user_message', at: '2026-12-25T00:00:03Z', content: '   ' })
    ].join('\n')
    const session = parseCodemSessionContent(FILE, content, 'linux')
    expect(session?.cwd).toBe('/repo')
    expect(session?.messageCount).toBe(1)
    expect(session?.previewMessages).toEqual([])
    expect(session?.title).toBe('CodeM f6b9ca29')
  })
})
