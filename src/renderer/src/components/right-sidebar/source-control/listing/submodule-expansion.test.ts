import { assert, describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { getSourceControlDirectoryActionPaths } from './directory-action-paths'
import {
  buildSubmoduleChildNodes,
  injectExpandedSubmoduleRows,
  type SubmoduleSectionTreeNode
} from './submodule-expansion'

function submodule(
  area: 'staged' | 'unstaged' = 'unstaged',
  path = 'specs',
  depth = 0
): SubmoduleSectionTreeNode & { type: 'file' } {
  return {
    type: 'file',
    key: `${area}::${path}`,
    name: 'specs',
    path,
    area,
    depth,
    entry: {
      path,
      area,
      status: 'modified',
      submodule: {
        commitChanged: area === 'staged',
        trackedChanges: area === 'unstaged',
        untrackedChanges: false
      }
    }
  }
}

function change(path: string, area: GitStatusEntry['area'] = 'unstaged'): GitStatusEntry {
  return { path, area, status: 'modified' }
}

describe('expanded submodule children', () => {
  it('keeps the intermediate directory directly beneath the submodule (#70606)', () => {
    const rows = injectExpandedSubmoduleRows(
      [submodule()],
      new Set(['unstaged::specs']),
      { 'unstaged::specs': { status: 'loaded', entries: [change('task-a/file.md')] } },
      '',
      '',
      new Set()
    )

    expect(rows).toMatchObject([
      { type: 'file', path: 'specs', depth: 0 },
      {
        type: 'directory',
        name: 'task-a',
        path: 'specs/task-a',
        key: 'submodule-dir::unstaged::specs/task-a',
        depth: 1,
        fileCount: 1
      },
      {
        type: 'file',
        name: 'file.md',
        path: 'specs/task-a/file.md',
        depth: 2,
        entry: { path: 'specs/task-a/file.md', submoduleRoot: 'specs' }
      }
    ])
  })

  it('compacts single-folder chains relative to a nested submodule and retains siblings', () => {
    const entries = [
      change('README.md'),
      change('文档/子目录/说明.md'),
      change('task-a/file.md'),
      change('task-a/sub/deep/other.md')
    ]
    const rows = injectExpandedSubmoduleRows(
      [submodule('unstaged', 'packages/specs', 1)],
      new Set(['unstaged::packages/specs']),
      { 'unstaged::packages/specs': { status: 'loaded', entries } },
      '',
      '',
      new Set()
    )

    expect(rows.slice(1)).toMatchObject([
      { type: 'directory', name: 'task-a', depth: 2, fileCount: 2 },
      { type: 'directory', name: 'sub/deep', path: 'packages/specs/task-a/sub/deep', depth: 3 },
      { type: 'file', name: 'other.md', depth: 4, entry: { submoduleRoot: 'packages/specs' } },
      { type: 'file', name: 'file.md', depth: 3 },
      { type: 'directory', name: '文档/子目录', depth: 2 },
      { type: 'file', path: 'packages/specs/文档/子目录/说明.md', depth: 3 },
      { type: 'file', name: 'README.md', depth: 2 }
    ])
  })

  it('collapses only the requested area and keeps siblings and the truncation marker', () => {
    const entries = [change('task-a/file.md'), change('README.md')]
    const keys = (collapsed: ReadonlySet<string>) =>
      injectExpandedSubmoduleRows(
        [submodule(), submodule('staged')],
        new Set(['unstaged::specs', 'staged::specs']),
        {
          'unstaged::specs': { status: 'loaded', entries, didHitLimit: true },
          'staged::specs': { status: 'loaded', entries }
        },
        '',
        '',
        collapsed
      ).map((row) => row.key)

    expect(keys(new Set(['submodule-dir::unstaged::specs/task-a']))).toEqual([
      'unstaged::specs',
      'submodule-dir::unstaged::specs/task-a',
      'unstaged::specs/README.md',
      'submodule-truncated::unstaged::specs',
      'staged::specs',
      'submodule-dir::staged::specs/task-a',
      'staged::specs/task-a/file.md',
      'staged::specs/README.md'
    ])
    expect(keys(new Set())).toContain('unstaged::specs/task-a/file.md')
  })

  it('reuses a loaded child tree across recomputes until the parent row moves', () => {
    const statusByKey = {
      'unstaged::specs': { status: 'loaded' as const, entries: [change('task-a/file.md')] }
    }
    const childRows = (depth: number, collapsed: ReadonlySet<string>) =>
      injectExpandedSubmoduleRows(
        [submodule('unstaged', 'specs', depth)],
        new Set(['unstaged::specs']),
        statusByKey,
        '',
        '',
        collapsed
      ).slice(1)

    const [directory] = childRows(0, new Set())
    expect(childRows(0, new Set(['submodule-dir::unstaged::specs/task-a']))).toEqual([directory])
    expect(childRows(0, new Set())[0]).toBe(directory)
    expect(childRows(1, new Set())[0]).toMatchObject({ key: directory.key, depth: 2 })
  })

  it('keeps both inner areas distinct while excluding both from parent directory actions', () => {
    const [directory] = buildSubmoduleChildNodes(submodule(), [
      change('task-a/file.md', 'staged'),
      change('task-a/file.md', 'unstaged')
    ])
    assert(directory?.type === 'directory')
    expect(directory.fileCount).toBe(2)
    expect(directory.children).toMatchObject([
      { type: 'file', key: 'staged::specs/task-a/file.md', area: 'staged' },
      { type: 'file', key: 'unstaged::specs/task-a/file.md', area: 'unstaged' }
    ])
    expect(getSourceControlDirectoryActionPaths(directory)).toEqual({
      stagePaths: [],
      unstagePaths: [],
      discardPaths: []
    })
  })

  it('forces staged child ownership on grouped children', () => {
    expect(buildSubmoduleChildNodes(submodule('staged'), [change('task-a/file.md')])).toMatchObject(
      [
        {
          type: 'directory',
          area: 'staged',
          children: [
            { type: 'file', area: 'staged', entry: { area: 'staged', submoduleRoot: 'specs' } }
          ]
        }
      ]
    )
  })
})
