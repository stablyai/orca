// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { groupSourceControlEntries } from '../../../../../../shared/source-control/listing/source-control-section-order'
import { buildGitStatusSourceControlTree } from '../../../../../../shared/source-control/listing/source-control-tree'
import { getSourceControlDirectoryActionPaths } from '../listing/directory-action-paths'
import { useSourceControlBulkActions } from './use-bulk-actions'

const git = vi.hoisted(() => ({
  stage: vi.fn(),
  bulkStage: vi.fn(),
  bulkUnstage: vi.fn(),
  discard: vi.fn(),
  bulkDiscard: vi.fn()
}))

beforeEach(() => {
  for (const mock of Object.values(git)) {
    mock.mockReset().mockResolvedValue(undefined)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the git bridge is read.
  window.api = { git } as never
})

afterEach(() => {
  cleanup()
})

const WORKTREE = '/repo::/repo'

const intentToAddRename: GitStatusEntry = {
  path: 'b.txt',
  oldPath: 'a.txt',
  status: 'renamed',
  area: 'unstaged'
}
// Git reports the edit of a staged rename as a modified row that still carries the old name.
const modifiedAfterStagedRename: GitStatusEntry = {
  path: 'c.txt',
  oldPath: 'd.txt',
  status: 'modified',
  area: 'unstaged'
}
const plainModified: GitStatusEntry = { path: 'plain.txt', status: 'modified', area: 'unstaged' }

function renderBulkActions(entries: GitStatusEntry[], selected: GitStatusEntry[] = entries) {
  const flat = new Map(
    entries.map((entry) => [
      `${entry.area}:${entry.path}`,
      { key: `${entry.area}:${entry.path}`, entry, area: entry.area }
    ])
  )
  return renderHook(() =>
    useSourceControlBulkActions({
      selectedKeys: new Set(selected.map((entry) => `${entry.area}:${entry.path}`)),
      flatEntriesByKey: flat,
      activeRepoTarget: { kind: 'local' },
      activeWorktreeId: WORKTREE,
      worktreePath: '/repo',
      grouped: groupSourceControlEntries(entries),
      isStatusTruncated: false,
      clearSelection: vi.fn(),
      refreshActiveGitStatusAfterMutation: async () => {}
    })
  )
}

describe('group stage actions on an unstaged rename row', () => {
  it.each([
    ['an intent-to-add rename', intentToAddRename, ['b.txt', 'a.txt']],
    ['the modified row of a staged rename', modifiedAfterStagedRename, ['c.txt']],
    ['a plain modified row', plainModified, ['plain.txt']]
  ])('Stage on a selection sends the paths of %s', async (_name, entry, expected) => {
    const { result } = renderBulkActions([entry])
    await act(async () => result.current.handleBulkStage())
    expect(git.bulkStage).toHaveBeenCalledWith(
      expect.objectContaining({ worktreePath: '/repo', filePaths: expected })
    )
  })

  it.each([
    ['an intent-to-add rename', intentToAddRename, ['b.txt', 'a.txt']],
    ['the modified row of a staged rename', modifiedAfterStagedRename, ['c.txt']],
    ['a plain modified row', plainModified, ['plain.txt']]
  ])('Stage All sends the paths of %s', async (_name, entry, expected) => {
    const { result } = renderBulkActions([entry], [])
    await act(async () => result.current.handleStageAllPrimary())
    expect(git.bulkStage).toHaveBeenCalledWith(
      expect.objectContaining({ worktreePath: '/repo', filePaths: expected })
    )
  })
})

describe('folder actions on an unstaged rename row', () => {
  it.each([
    ['an intent-to-add rename', intentToAddRename, ['dir/b.txt', 'dir/a.txt']],
    ['the modified row of a staged rename', modifiedAfterStagedRename, ['dir/c.txt']],
    ['a plain modified row', plainModified, ['dir/plain.txt']]
  ])('Stage and Discard on a folder send the paths of %s', (_name, entry, expected) => {
    const inFolder = (path: string | undefined) => path && `dir/${path}`
    const [folder] = buildGitStatusSourceControlTree('unstaged', [
      { ...entry, path: `dir/${entry.path}`, oldPath: inFolder(entry.oldPath) }
    ])
    if (folder?.type !== 'directory') {
      throw new Error('expected a folder node')
    }
    const actionPaths = getSourceControlDirectoryActionPaths(folder)
    expect(actionPaths.stagePaths).toEqual(expected)
    expect(actionPaths.discardPaths).toEqual(expected)
  })
})
