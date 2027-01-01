import { describe, expect, it } from 'vitest'
import { ownApprovalRecord } from '#shared/agent-session/requests/prompts/agent-session-approval-record'
import { structuredAgentSessionAwaitedPrompt } from '#shared/agent-session/view/structured-agent-session-awaited-prompt'
import { workerApprovalRecord } from '#shared/orchestration/approvals/worker-approval-record'
import { workerApprovalPayload } from '../../../runtime/orchestration/workers/approvals/worker-approval'
import type { NativeChatApprovalJournalSay } from '#shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { chatApprovalFromJournal } from '#shared/native-chat/input/native-chat-interactive-prompt'
import {
  readNativeChatApprovalChange,
  repeatsApprovalChangeFile
} from '#shared/native-chat/input/native-chat-approval-change'
import { acpPermissionPresentation } from '../../../acp/requests/acp-timeline-requests'
import { CODEX_COMMAND_APPROVAL_METHOD } from '../../../codex/structured/prompts/codex-prompt-registry'
import { codexApprovalItem } from '../../../codex/structured/prompts/codex-structured-prompt-items'
import { claudeEditApprovalDetail } from './claude-edit-approval-detail'

const EDIT = { file_path: '/w/a.ts', old_string: 'b\n@@ -9 +9 @@', new_string: 'c\n@@ -9 +9 @@' }
const DIFF_COMMAND = "echo '\n@@ -1 +1 @@\n-a\n+b'"
const translatedSay: NativeChatApprovalJournalSay = (id, values) =>
  values ? `[es:${id}:${values.value0}]` : `[es:${id}]`

// People allow an edit on this card alone, so what it cannot show whole must not be previewed.
describe('an edit approval', () => {
  it('previews one edit of one file', () => {
    const detail = claudeEditApprovalDetail('Edit', EDIT)
    expect(readNativeChatApprovalChange(detail ?? '')).toMatchObject({
      path: '/w/a.ts',
      added: 1,
      removed: 1,
      lines: [
        { kind: 'del', text: 'b' },
        { kind: 'add', text: 'c' }
      ]
    })
  })

  // The counts are those of the red and green lines, not of the file's.
  it.each([
    ['a replacement inside a line', 'rate = 12', 'rate = 15', ['-rate = 12', '+rate = 15'], [1, 1]],
    ['lines added between others', 'a\nc', 'a\nb\nc', ['+b'], [1, 0]],
    ['lines added at the end', 'run()', 'run()\nend()', ['-run()', '+run()', '+end()'], [2, 1]],
    ['a removal', 'a\nb', '', ['-a', '-b'], [0, 2]]
  ])('previews %s', (_name, old_string, new_string, lines, counts) => {
    const detail = claudeEditApprovalDetail('Edit', { ...EDIT, old_string, new_string })
    const change = readNativeChatApprovalChange(detail ?? '')
    expect(change?.lines.map(({ kind, text }) => (kind === 'add' ? '+' : '-') + text)).toEqual(
      lines
    )
    expect([change?.added, change?.removed]).toEqual(counts)
  })

  it('keeps every changed line when the edit is longer than the preview', () => {
    const old_string = Array.from({ length: 14 }, (_, line) => `old ${line}`).join('\n')
    const new_string = Array.from({ length: 14 }, (_, line) => `new ${line}`).join('\n')
    const detail = claudeEditApprovalDetail('Edit', { ...EDIT, old_string, new_string })
    const change = readNativeChatApprovalChange(detail ?? '')
    expect(change?.removed).toBe(14)
    expect(change?.added).toBe(14)
    expect(change?.lines).toHaveLength(28)
    expect(change?.lines.at(-1)).toMatchObject({ kind: 'add', text: 'new 13' })
  })

  it('drops a description that only names the file', () => {
    const change = readNativeChatApprovalChange(claudeEditApprovalDetail('Edit', EDIT) ?? '')
    expect(repeatsApprovalChangeFile('a.ts', change)).toBe(true)
  })

  it('keeps a description that says more than the file', () => {
    const change = readNativeChatApprovalChange(claudeEditApprovalDetail('Edit', EDIT) ?? '')
    expect(repeatsApprovalChangeFile('a.ts and b.ts', change)).toBe(false)
  })

  it.each([
    ['an unknown field', 'Edit', { ...EDIT, mode: 'all files' }],
    ['every match', 'Edit', { ...EDIT, replace_all: true }],
    ['a whole file', 'Write', { file_path: '/w/a.ts', content: 'c' }],
    ['a lone line break', 'Edit', { ...EDIT, old_string: '\n', new_string: '' }],
    ['a line joined to the next', 'Edit', { ...EDIT, old_string: '}\n', new_string: ')' }],
    ['a CRLF line joined', 'Edit', { ...EDIT, old_string: '}\r\n', new_string: ')' }],
    ['a lone CR put in front', 'Edit', { ...EDIT, old_string: 'a', new_string: '\rb' }],
    ['two joined lines', 'Edit', { ...EDIT, old_string: 'left\nright', new_string: 'leftright' }],
    ['an unseen change', 'Edit', { ...EDIT, old_string: 'a\tb', new_string: 'a\u034f b' }]
  ])('leaves %s to the full detail', (_name, tool, input) => {
    expect(claudeEditApprovalDetail(tool, input)).toBeNull()
  })

  it.each([
    ['a deleted patch file', 'delete /w/a.patch\n\n@@ -1 +1 @@\n-x\n+y'],
    ['a moved file', 'update a -> b\n\n@@ -1 +1 @@\n-x\n+y'],
    ['a new or replaced file', 'a.ts\n\n@@ -0,0 +1 @@\n+y'],
    [
      'a detail that was cut',
      'update a\n\n@@ -1 +1 @@\n-x\n+y\n[Orca: output truncated — 90000 bytes total]'
    ],
    ['two files', 'update a\nupdate b\n\na\n@@ -1 +1 @@\n-x\n+y\n\nb\n@@ -1 +1 @@\n-x\n+y'],
    ['text between the lines', 'update a\n\n@@ -1 +1 @@\n-x\nalso runs a script\n+y']
  ])('does not preview %s', (_name, detail) => {
    expect(readNativeChatApprovalChange(detail)).toBeNull()
  })

  it('keeps untagged command text out of edit previews across title translation', () => {
    const body = codexApprovalItem({
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { command: DIFF_COMMAND },
      detail: null
    })
    for (const say of [undefined, translatedSay]) {
      const approval = chatApprovalFromJournal(body, say)
      expect(approval.isCommand).toBe(true)
      expect(approval.detail).toBe(DIFF_COMMAND)
      expect(readNativeChatApprovalChange(DIFF_COMMAND, approval)).toBeNull()
    }
  })

  it('keeps ShellExec command text out of edit previews', () => {
    expect(readNativeChatApprovalChange(DIFF_COMMAND, { toolName: 'ShellExec' })).toBeNull()
  })

  it.each(['src/checkout.ts', 'bash', 'Shell', 'Run a command?'])('keeps ACP edit %s', (path) => {
    const { body } = acpPermissionPresentation({
      sessionId: 's',
      toolCall: {
        toolCallId: 'c',
        kind: 'edit',
        title: path,
        content: [{ type: 'diff', path, oldText: 'a\n', newText: 'b\n' }]
      },
      options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }]
    })
    if (body.kind !== 'approval') {
      throw new Error('Expected an edit approval')
    }
    const pending = structuredAgentSessionAwaitedPrompt([
      { itemId: 'i', revision: 1, sequence: 1, observedAt: 1, body }
    ])
    const worker = workerApprovalPayload({
      approvalId: 'i',
      item: body,
      worker: { handle: 'worker', dispatchId: 'd', taskId: 't' },
      outcome: { by: 'person', decision: 'allow', reason: null, reasonDelivered: false }
    })
    const record = ownApprovalRecord(
      {
        ...body,
        resolution: {
          state: 'resolved',
          selectedOptionId: 'once',
          resolvedBy: 'person',
          resolvedAt: 2
        }
      },
      translatedSay
    )
    expect([pending.awaitsApproval?.tool, record.tool, workerApprovalRecord(worker).tool]).toEqual([
      path,
      path,
      path
    ])
    expect(worker.summary.isCommand).toBe(false)
    expect(record.sentence).toBe('youAllowed')
    const approval = chatApprovalFromJournal(body, translatedSay)
    expect(approval.title).toBe(path)
    expect(approval.isCommand).toBe(false)
    expect(readNativeChatApprovalChange(approval.detail ?? '', approval)).toMatchObject({
      lines: [
        { kind: 'del', text: 'a' },
        { kind: 'add', text: 'b' }
      ]
    })
  })
})
