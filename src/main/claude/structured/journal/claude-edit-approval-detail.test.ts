import { describe, expect, it } from 'vitest'
import {
  readNativeChatApprovalChange,
  repeatsApprovalChangeFile
} from '#shared/native-chat/input/native-chat-approval-change'
import { claudeEditApprovalDetail } from './claude-edit-approval-detail'

const EDIT = { file_path: '/w/a.ts', old_string: 'b\n@@ -9 +9 @@', new_string: 'c\n@@ -9 +9 @@' }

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
    ['a whole file', 'Write', { file_path: '/w/a.ts', content: 'c' }]
  ])('leaves %s to the full detail', (_name, tool, input) => {
    expect(claudeEditApprovalDetail(tool, input)).toBeNull()
  })

  it.each([
    ['a deleted patch file', 'delete /w/a.patch\n\n@@ -1 +1 @@\n-x\n+y'],
    ['a moved file', 'update a -> b\n\n@@ -1 +1 @@\n-x\n+y'],
    ['a new or replaced file', 'a.ts\n\n@@ -0,0 +1 @@\n+y'],
    ['two files', 'update a\nupdate b\n\na\n@@ -1 +1 @@\n-x\n+y\n\nb\n@@ -1 +1 @@\n-x\n+y'],
    ['text between the lines', 'update a\n\n@@ -1 +1 @@\n-x\nalso runs a script\n+y']
  ])('does not preview %s', (_name, detail) => {
    expect(readNativeChatApprovalChange(detail)).toBeNull()
  })
})
