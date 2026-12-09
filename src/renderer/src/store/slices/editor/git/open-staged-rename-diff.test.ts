import { expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'

const rename: GitStatusEntry = {
  path: 'src/new.ts',
  oldPath: 'src/old.ts',
  status: 'renamed',
  area: 'staged'
}

type Row = {
  name: string
  entries: GitStatusEntry[] | undefined
  root: string
  relativePath: string
  staged: boolean
  oldPath: string | undefined
  expected: string | undefined
}

const base = { entries: [rename], root: '/repo', relativePath: 'src/new.ts', staged: true }

// CLI and RPC opens may send no oldPath; a staged diff reads its left side from HEAD:<oldPath ?? path>.
it.each<Row>([
  { ...base, name: 'a held staged rename', oldPath: undefined, expected: 'src/old.ts' },
  {
    ...base,
    name: 'a Windows path',
    root: 'C:\\repo',
    relativePath: 'src\\new.ts',
    oldPath: undefined,
    expected: 'src/old.ts'
  },
  {
    ...base,
    name: 'a POSIX name with a backslash',
    relativePath: 'src\\new.ts',
    oldPath: undefined,
    expected: undefined
  },
  { ...base, name: 'the caller oldPath', oldPath: 'src/sent.ts', expected: 'src/sent.ts' },
  { ...base, name: 'no held status', entries: undefined, oldPath: undefined, expected: undefined },
  { ...base, name: 'an unstaged diff', staged: false, oldPath: undefined, expected: undefined },
  {
    ...base,
    name: 'a staged edit',
    entries: [{ path: 'src/new.ts', status: 'modified', area: 'staged' }],
    oldPath: undefined,
    expected: undefined
  }
])(
  'takes the rename source from $name',
  ({ entries, root, relativePath, staged, oldPath, expected }) => {
    const store = createEditorTabsStore()
    store.getState().setGitStatus('wt-2', { entries: [rename], conflictOperation: 'unknown' })
    if (entries) {
      store.getState().setGitStatus('wt-1', { entries, conflictOperation: 'unknown' })
    }
    const sep = root.startsWith('/') ? '/' : '\\'
    store
      .getState()
      .openDiff('wt-1', `${root}${sep}${relativePath}`, relativePath, 'typescript', staged, {
        oldPath
      })
    expect(store.getState().openFiles.map((file) => file.branchOldPath)).toEqual([expected])
  }
)
