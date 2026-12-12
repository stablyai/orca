import { describe, expect, it } from 'vitest'
import { findGitConflictBlocks } from './monaco-conflict-decorations'

describe('findGitConflictBlocks', () => {
  it('takes the first separator, so an incoming Markdown heading underline stays incoming text', () => {
    const conflict = [
      '# x',
      '<<<<<<< HEAD',
      'ours intro',
      '=======',
      'Setup',
      '=======',
      '',
      'run it',
      '>>>>>>> theirs'
    ].join('\n')
    expect(findGitConflictBlocks(conflict)).toEqual([
      { startLine: 2, separatorLine: 4, endLine: 9 }
    ])
    expect(
      findGitConflictBlocks(
        [
          '<<<<<<< HEAD',
          'a',
          '||||||| base',
          'b',
          '=======',
          'c',
          '=======',
          '>>>>>>> theirs'
        ].join('\n')
      )
    ).toEqual([{ startLine: 1, baseLine: 3, separatorLine: 5, endLine: 8 }])
    expect(
      findGitConflictBlocks(
        [
          '<<<<<<< HEAD',
          'Heading',
          '=======',
          'ours',
          '||||||| base',
          'base',
          '=======',
          'theirs',
          '>>>>>>> theirs'
        ].join('\n')
      )
    ).toEqual([{ startLine: 1, baseLine: 5, separatorLine: 7, endLine: 9 }])
  })
})
