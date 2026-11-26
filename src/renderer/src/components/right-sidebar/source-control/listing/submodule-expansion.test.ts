import { expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  injectExpandedSubmoduleEntries,
  injectExpandedSubmoduleRows,
  type SubmoduleSectionTreeNode
} from './submodule-expansion'

const gitlink: GitStatusEntry = {
  path: 'modules/widget',
  status: 'modified',
  area: 'unstaged',
  submodule: { commitChanged: false, trackedChanges: true, untrackedChanges: false }
}
const parentNode: SubmoduleSectionTreeNode = {
  type: 'file',
  key: 'unstaged::modules/widget',
  name: 'widget',
  path: 'modules/widget',
  entry: gitlink,
  area: 'unstaged',
  depth: 1
}

it('keeps inner submodule folders so equal basenames stay distinguishable', () => {
  const inner: GitStatusEntry[] = [
    { path: 'tests/index.ts', status: 'modified', area: 'unstaged' },
    { path: 'src/index.ts', status: 'modified', area: 'unstaged' },
    { path: 'README.md', status: 'modified', area: 'unstaged' }
  ]
  const rows = injectExpandedSubmoduleRows(
    [parentNode],
    new Set(['unstaged::modules/widget']),
    { 'unstaged::modules/widget': { status: 'loaded', entries: inner } },
    'loading',
    'empty',
    new Set(['dir::unstaged::modules/widget/tests'])
  )
  expect(rows.map((row) => [row.type, row.key, 'name' in row ? row.name : '', row.depth])).toEqual([
    ['file', 'unstaged::modules/widget', 'widget', 1],
    ['directory', 'dir::unstaged::modules/widget/src', 'src', 2],
    ['file', 'unstaged::modules/widget/src/index.ts', 'index.ts', 3],
    ['directory', 'dir::unstaged::modules/widget/tests', 'tests', 2],
    ['file', 'unstaged::modules/widget/README.md', 'README.md', 2]
  ])
})

it('shows a failed re-read beside the last known child rows', () => {
  const rows = injectExpandedSubmoduleEntries(
    [gitlink],
    new Set(['unstaged::modules/widget']),
    {
      'unstaged::modules/widget': {
        status: 'loaded',
        entries: [{ path: 'src/a.ts', status: 'modified', area: 'unstaged' }],
        error: 'rpc timed out'
      }
    },
    'loading',
    'empty'
  )
  expect(rows.map((row) => (row.type === 'entry' ? row.entry.path : row.message))).toEqual([
    'modules/widget',
    'rpc timed out',
    'modules/widget/src/a.ts'
  ])
})
