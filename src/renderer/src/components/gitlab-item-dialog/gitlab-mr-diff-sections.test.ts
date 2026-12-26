import { expect, it } from 'vitest'
import type { GitLabMRFile } from '../../../../shared/gitlab/gitlab-types'
import { buildGitLabMRDiffEntries, parseGitLabUnifiedDiff } from './gitlab-mr-diff-sections'

const file = (overrides: Partial<GitLabMRFile>): GitLabMRFile => ({
  path: 'src/app.ts',
  status: 'modified',
  additions: 0,
  deletions: 0,
  isBinary: false,
  ...overrides
})

it('keeps real line numbers across hunks and restores both sides', () => {
  const diff = [
    '@@ -1,3 +1,4 @@',
    ' line1',
    '-old',
    '+new',
    '+added',
    ' line2',
    '@@ -9,3 +10,3 @@',
    ' ctx',
    '-before',
    '+after',
    ' end'
  ].join('\n')
  expect(parseGitLabUnifiedDiff(diff)).toEqual({
    kind: 'text',
    originalContent: [
      'line1',
      'old',
      'line2',
      '⋯',
      '⋯',
      '⋯',
      '⋯',
      '⋯',
      'ctx',
      'before',
      'end'
    ].join('\n'),
    modifiedContent: [
      'line1',
      'new',
      'added',
      'line2',
      '⋯',
      '⋯',
      '⋯',
      '⋯',
      '⋯',
      'ctx',
      'after',
      'end'
    ].join('\n'),
    commentableNewLines: [1, 2, 3, 4, 10, 11, 12],
    originalLineCount: 11,
    modifiedLineCount: 12
  })
})

it('builds added and deleted sections without phantom lines on the empty side', () => {
  const [added] = buildGitLabMRDiffEntries([
    file({ status: 'added', additions: 2, diff: '@@ -0,0 +1,2 @@\n+first\n+second\n' })
  ])
  expect(added.kind).toBe('section')
  if (added.kind !== 'section') {
    throw new Error('expected added section')
  }
  expect(added.section.status).toBe('added')
  expect(added.section.originalContent).toBe('')
  expect(added.section.modifiedContent).toBe('first\nsecond')
  expect(added.section.diffResult?.kind).toBe('text')
  expect(added.commentableNewLines).toEqual([1, 2])

  const [deleted] = buildGitLabMRDiffEntries([
    file({ status: 'removed', deletions: 2, diff: '@@ -1,2 +0,0 @@\n-first\n-second\n' })
  ])
  expect(deleted.kind).toBe('section')
  if (deleted.kind !== 'section') {
    throw new Error('expected deleted section')
  }
  expect(deleted.section.status).toBe('deleted')
  expect(deleted.section.originalContent).toBe('first\nsecond')
  expect(deleted.section.modifiedContent).toBe('')
  expect(deleted.commentableNewLines).toEqual([])
})

it('strips CRLF and no-newline markers while carrying the old path for renames', () => {
  const diff =
    '@@ -1 +1 @@\r\n-old\r\n\\ No newline at end of file\r\n+new\r\n\\ No newline at end of file\r\n'
  const [entry] = buildGitLabMRDiffEntries([
    file({ status: 'renamed', oldPath: 'src/old-app.ts', diff })
  ])
  expect(entry.kind).toBe('section')
  if (entry.kind !== 'section') {
    throw new Error('expected renamed section')
  }
  expect(entry.section.oldPath).toBe('src/old-app.ts')
  expect(entry.section.status).toBe('renamed')
  expect(entry.section.originalContent).toBe('old')
  expect(entry.section.modifiedContent).toBe('new')
  expect(entry.commentableNewLines).toEqual([1])
})

it('maps binary, missing, and unparseable diffs to explicit fallbacks', () => {
  const [binary, missing, raw] = buildGitLabMRDiffEntries([
    file({ path: 'logo.png', isBinary: true }),
    file({ path: 'empty.ts' }),
    file({ path: 'odd.txt', diff: 'Binary files a/odd.txt and b/odd.txt differ' })
  ])
  expect(binary.kind).toBe('section')
  if (binary.kind !== 'section') {
    throw new Error('expected binary section')
  }
  expect(binary.section.diffResult).toMatchObject({
    kind: 'binary',
    originalIsBinary: true,
    modifiedIsBinary: true
  })
  expect(binary.section.largeDiffRenderLimit).toBeNull()
  expect(binary.commentableNewLines).toEqual([])
  expect(missing).toMatchObject({ kind: 'unavailable', file: { path: 'empty.ts' } })
  expect(raw).toMatchObject({
    kind: 'raw',
    file: { path: 'odd.txt' },
    diff: 'Binary files a/odd.txt and b/odd.txt differ'
  })
  expect(parseGitLabUnifiedDiff('')).toBeNull()
  expect(parseGitLabUnifiedDiff('diff --git a/x b/x')).toBeNull()
})

it('falls back to a render limit before allocating lines past the hunk offset cap', () => {
  const [entry] = buildGitLabMRDiffEntries([
    file({ path: 'huge.ts', diff: '@@ -130000,1 +130000,1 @@\n-a\n+b' })
  ])
  expect(entry.kind).toBe('section')
  if (entry.kind !== 'section') {
    throw new Error('expected limited section')
  }
  expect(entry.section.originalContent).toBe('')
  expect(entry.section.modifiedContent).toBe('')
  expect(entry.section.largeDiffRenderLimit).toMatchObject({
    limited: true,
    reason: 'line-count',
    lineCounts: { original: 130000, modified: 130000 }
  })
  expect(entry.commentableNewLines).toEqual([])
})
