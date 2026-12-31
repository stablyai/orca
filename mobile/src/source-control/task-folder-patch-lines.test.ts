import { expect, it } from 'vitest'
import { taskFolderPatchLines } from './task-folder-patch-lines'

it('reads headers from the patch structure and CRLF as one line end', () => {
  const patch = [
    'diff --git a/a.sql b/a.sql',
    'index 1111111..2222222 100644',
    '--- a/a.sql',
    '+++ b/a.sql',
    '@@ -1,2 +1,2 @@',
    '--- old note\r',
    '+++ new note\r',
    ' select 1;\r',
    '--- a/b.sql',
    '+++ b/b.sql',
    '@@ -4 +4 @@',
    '--- last',
    '+++ last',
    '--- /dev/null',
    '+++ b/untracked.txt',
    '+++ first'
  ].join('\n')

  expect(taskFolderPatchLines(patch)).toMatchObject([
    { kind: 'header', text: 'diff --git a/a.sql b/a.sql' },
    { kind: 'header', text: 'index 1111111..2222222 100644' },
    { kind: 'header', text: '--- a/a.sql' },
    { kind: 'header', text: '+++ b/a.sql' },
    { kind: 'header', text: '@@ -1,2 +1,2 @@' },
    { kind: 'removed', text: '--- old note' },
    { kind: 'added', text: '+++ new note' },
    { kind: 'plain', text: ' select 1;' },
    { kind: 'header', text: '--- a/b.sql' },
    { kind: 'header', text: '+++ b/b.sql' },
    { kind: 'header', text: '@@ -4 +4 @@' },
    { kind: 'removed', text: '--- last' },
    { kind: 'added', text: '+++ last' },
    { kind: 'header', text: '--- /dev/null' },
    { kind: 'header', text: '+++ b/untracked.txt' },
    { kind: 'added', text: '+++ first' }
  ])
})
