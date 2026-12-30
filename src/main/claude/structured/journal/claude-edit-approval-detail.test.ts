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

  it('previews an edit inside a line and lines added between others', () => {
    const read = (old_string: string, new_string: string) =>
      readNativeChatApprovalChange(
        claudeEditApprovalDetail('Edit', { ...EDIT, old_string, new_string }) ?? ''
      )?.lines.map(({ kind, text }) => `${kind} ${text}`)
    expect(read('rate = 12', 'rate = 15')).toEqual(['del rate = 12', 'add rate = 15'])
    expect(read('a', 'a\nb')).toEqual(['del a', 'add a', 'add b'])
    expect(read('a\nc', 'a\nb\nc')).toEqual(['add b'])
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
    ['a removed line break', 'Edit', { ...EDIT, old_string: '\n', new_string: '' }],
    ['two joined lines', 'Edit', { ...EDIT, old_string: 'a\n', new_string: 'a' }],
    ['a line put before', 'Edit', { ...EDIT, old_string: 'b', new_string: 'a\nb' }],
    ['removed text', 'Edit', { ...EDIT, old_string: 'a\nb', new_string: '' }]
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
})
