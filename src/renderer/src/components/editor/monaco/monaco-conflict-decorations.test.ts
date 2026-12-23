import { expect, it } from 'vitest'
import { findGitConflictBlocks } from './monaco-conflict-decorations'

// Written by git 2.43 for a rename/rename(1to2) conflict, which widens markers to eight characters.
const renameRenameConflict = [
  'l1',
  'l2',
  'l3',
  '<<<<<<<< HEAD:b.txt',
  'main4',
  '========',
  'side4',
  '>>>>>>>> side:c.txt',
  'l5',
  'l6',
  'l7',
  'l8',
  ''
].join('\n')

it('finds a conflict whose markers git widened beyond seven characters', () => {
  expect(findGitConflictBlocks(renameRenameConflict)).toEqual([
    { startLine: 4, separatorLine: 6, endLine: 8 }
  ])
})
