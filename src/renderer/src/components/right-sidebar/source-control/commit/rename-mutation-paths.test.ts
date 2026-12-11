import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import {
  getDiscardAllPaths,
  getStageAllPaths,
  getStageablePaths,
  getUnstageAllPaths
} from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'

const rename: GitStatusEntry = {
  path: 'new/file.txt',
  oldPath: 'old/file.txt',
  status: 'renamed',
  area: 'staged'
}

describe('rename mutation selection', () => {
  it('includes the old deletion for selection, directory and section unstaging', () => {
    expect(getUnstageAllPaths([rename])).toEqual(['new/file.txt', 'old/file.txt'])
  })

  it('unstages and restores both paths when discarding staged renames', () => {
    expect(getDiscardAllPaths([rename], 'staged')).toEqual(['new/file.txt', 'old/file.txt'])
  })

  it('leaves a copy source outside the selected mutation', () => {
    const copy = { ...rename, status: 'copied' as const }
    expect(getUnstageAllPaths([copy])).toEqual(['new/file.txt'])
    expect(getDiscardAllPaths([copy], 'staged')).toEqual(['new/file.txt'])
  })

  it('does not reset submodule-internal entries in the parent index', () => {
    expect(getUnstageAllPaths([{ ...rename, submoduleRoot: 'new' }])).toEqual([])
  })

  it.each([
    ['an intent-to-add rename', { ...rename, area: 'unstaged' as const }, true],
    [
      'the modified row of a staged rename',
      { ...rename, area: 'unstaged' as const, status: 'modified' as const },
      false
    ],
    [
      'a plain modified row',
      { path: 'new/file.txt', status: 'modified' as const, area: 'unstaged' as const },
      false
    ]
  ])('stages and discards %s with the paths it owns', (_name, entry, pairs) => {
    const expected = pairs ? ['new/file.txt', 'old/file.txt'] : ['new/file.txt']
    expect(getStageAllPaths([entry], 'unstaged')).toEqual(expected)
    expect(getStageablePaths([entry])).toEqual(expected)
    expect(getDiscardAllPaths([entry], 'unstaged')).toEqual(expected)
  })
})
