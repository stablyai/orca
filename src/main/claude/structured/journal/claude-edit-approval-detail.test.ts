import { describe, expect, it } from 'vitest'
import { readNativeChatApprovalChange } from '#shared/native-chat/input/native-chat-approval-change'
import { claudeEditApprovalDetail } from './claude-edit-approval-detail'

const EDIT = { file_path: '/w/a.ts', old_string: 'b\n@@ -9 +9 @@', new_string: 'c\n@@ -9 +9 @@' }

// People allow an edit on this card alone, so what it cannot show whole must not be previewed.
describe('an edit approval', () => {
  it('previews the change and says when it replaces every match', () => {
    const detail = claudeEditApprovalDetail('Edit', { ...EDIT, replace_all: true })
    expect(readNativeChatApprovalChange(detail ?? '')).toMatchObject({
      path: '/w/a.ts',
      everyMatch: true,
      added: 1,
      removed: 1,
      lines: [
        { kind: 'del', text: 'b' },
        { kind: 'add', text: 'c' }
      ]
    })
  })

  it('leaves an input with an unknown field to the full detail', () => {
    expect(claudeEditApprovalDetail('Edit', { ...EDIT, mode: 'all files' })).toBeNull()
  })

  it.each([
    ['two files', 'update a\nupdate b\n\na\n@@ -1 +1 @@\n-x\n+y\n\nb\n@@ -1 +1 @@\n-x\n+y'],
    ['text between the lines', 'update a\n\n@@ -1 +1 @@\n-x\nalso runs a script\n+y']
  ])('does not preview %s', (_name, detail) => {
    expect(readNativeChatApprovalChange(detail)).toBeNull()
  })
})
