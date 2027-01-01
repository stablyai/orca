import { describe, expect, it } from 'vitest'
import type { NativeChatApprovalJournalSay } from '#shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { chatApprovalFromJournal } from '#shared/native-chat/input/native-chat-interactive-prompt'
import {
  readNativeChatApprovalChange,
  repeatsApprovalChangeFile
} from '#shared/native-chat/input/native-chat-approval-change'
import { KIMI_ACP_DIALECT } from '../../../acp/acp-dialects/kimi-dialect'
import { acpPermissionPresentation } from '../../../acp/requests/acp-timeline-requests'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_FILE_CHANGE_APPROVAL_METHOD
} from '../../../codex/structured/prompts/codex-prompt-registry'
import { codexApprovalItem } from '../../../codex/structured/prompts/codex-structured-prompt-items'
import { claudeEditApprovalDetail } from './claude-edit-approval-detail'
import { claudeApprovalItem } from './claude-structured-prompt-items'

const EDIT = { file_path: '/w/a.ts', old_string: 'b\n@@ -9 +9 @@', new_string: 'c\n@@ -9 +9 @@' }
const DIFF_COMMAND = "echo '\n@@ -1 +1 @@\n-a\n+b'"
const translatedSay: NativeChatApprovalJournalSay = (id, values) =>
  values ? `[es:${id}:${values.value0}]` : `[es:${id}]`

const claudePendingApproval = (toolName: string, input: Record<string, unknown>) =>
  claudeApprovalItem({
    kind: 'approval',
    requestId: 'r-1',
    promptKey: 'p-1',
    toolUseId: 'tu-1',
    toolName,
    input,
    suggestions: [],
    questionIds: [],
    settle: () => {}
  })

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

  it('never parses command approvals containing diff lines as file edits, even with translated titles', () => {
    const codexCommand = codexApprovalItem({
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { command: DIFF_COMMAND },
      detail: null
    })
    for (const say of [undefined, translatedSay]) {
      const approval = chatApprovalFromJournal(codexCommand, say)
      expect(readNativeChatApprovalChange(approval.detail ?? '', approval)).toBeNull()
    }

    const claudeBash = {
      ...claudePendingApproval('Bash', { command: DIFF_COMMAND }),
      detail: DIFF_COMMAND
    }
    const claudeApproval = chatApprovalFromJournal(claudeBash, translatedSay)
    expect(readNativeChatApprovalChange(claudeApproval.detail ?? '', claudeApproval)).toBeNull()
    expect(readNativeChatApprovalChange(DIFF_COMMAND, { toolName: 'Bash' })).toBeNull()

    const kimi = KIMI_ACP_DIALECT.request!('session/request_permission', {
      sessionId: 's-1',
      toolCall: {
        toolCallId: 'c-1',
        kind: 'execute',
        title: 'Shell',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: `Requesting approval to ${DIFF_COMMAND}` }
          }
        ]
      },
      options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
      ]
    })!
    expect(kimi.body.kind).toBe('approval')
    if (kimi.body.kind === 'approval') {
      const kimiApproval = chatApprovalFromJournal(kimi.body, translatedSay)
      expect(readNativeChatApprovalChange(kimiApproval.detail ?? '', kimiApproval)).toBeNull()
    }
  })

  it('still previews legitimate Claude, Codex, and OpenCode file-edit approvals with translated titles', () => {
    const claudeEdit = claudePendingApproval('Edit', EDIT)
    const claudeApproval = chatApprovalFromJournal(claudeEdit, translatedSay)
    expect(readNativeChatApprovalChange(claudeApproval.detail ?? '', claudeApproval)).toMatchObject(
      {
        path: '/w/a.ts',
        added: 1,
        removed: 1,
        lines: [
          { kind: 'del', text: 'b' },
          { kind: 'add', text: 'c' }
        ]
      }
    )

    const codexEdit = codexApprovalItem({
      method: CODEX_FILE_CHANGE_APPROVAL_METHOD,
      params: {
        changes: [{ path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new' }]
      },
      detail: null
    })
    const codexApproval = chatApprovalFromJournal(codexEdit, translatedSay)
    expect(readNativeChatApprovalChange(codexApproval.detail ?? '', codexApproval)).toMatchObject({
      path: 'src/a.ts',
      added: 1,
      removed: 1,
      lines: [
        { kind: 'del', text: 'old' },
        { kind: 'add', text: 'new' }
      ]
    })

    const openCodeEdit = acpPermissionPresentation({
      sessionId: 's-1',
      toolCall: {
        toolCallId: 'c-2',
        kind: 'edit',
        title: 'src/a.ts',
        content: [{ type: 'diff', path: 'src/a.ts', oldText: 'old\n', newText: 'new\n' }]
      },
      options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
      ]
    })
    expect(openCodeEdit.body.kind).toBe('approval')
    if (openCodeEdit.body.kind === 'approval') {
      const openCodeApproval = chatApprovalFromJournal(openCodeEdit.body, translatedSay)
      expect(
        readNativeChatApprovalChange(openCodeApproval.detail ?? '', openCodeApproval)
      ).toMatchObject({
        path: null,
        added: 1,
        removed: 1,
        lines: [
          { kind: 'del', text: 'old' },
          { kind: 'add', text: 'new' }
        ]
      })
    }
  })
})
