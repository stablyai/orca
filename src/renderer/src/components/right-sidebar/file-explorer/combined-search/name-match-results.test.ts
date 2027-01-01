import { expect, it } from 'vitest'
import {
  findNameMatches,
  prepareFolderMatchCandidates,
  prepareNameMatchCandidates
} from './name-match-results'

const ROOT = '/repo'

it('lists named folders (empty ones the tree listed too), never the folders beneath them', () => {
  const files = prepareNameMatchCandidates(
    [
      'research/methodology/notes/a.md',
      'core/methodology_validation/run.py',
      'archive/old/methodology.txt'
    ],
    ROOT
  )
  const result = findNameMatches({
    candidates: prepareFolderMatchCandidates(files, ['archive/methodology_archive'], ROOT),
    query: 'methodology',
    worktreePath: ROOT,
    displayRootPath: ROOT,
    showDotfiles: false,
    limit: null,
    kind: 'folder'
  })
  expect(result.matches.map((match) => match.relativePath)).toEqual([
    'research/methodology',
    'archive/methodology_archive',
    'core/methodology_validation'
  ])
})
