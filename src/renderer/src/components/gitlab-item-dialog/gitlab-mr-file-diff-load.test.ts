import { expect, it, vi } from 'vitest'
import type { GitLabMRFile, GitLabMRFileContents } from '../../../../shared/gitlab/gitlab-types'
import { getGitLabFileFallbackKind, loadGitLabMRFileDiff } from './gitlab-mr-file-diff-load'

const refs = { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) }
const textContents: GitLabMRFileContents = {
  original: 'old\n',
  modified: 'new\n',
  originalIsBinary: false,
  modifiedIsBinary: false
}
const modified: GitLabMRFile = {
  path: 'src/app.ts',
  status: 'modified',
  additions: 1,
  deletions: 1,
  isBinary: false,
  diff: '@@ -1 +1 @@\n-old\n+new\n'
}

it('passes both sides of the file to the viewer, read at the diff commits', async () => {
  const readContents = vi.fn(async () => textContents)
  const loaded = await loadGitLabMRFileDiff({ file: modified, refs, readContents })
  expect(loaded).toEqual({
    result: {
      kind: 'text',
      originalContent: 'old\n',
      modifiedContent: 'new\n',
      originalIsBinary: false,
      modifiedIsBinary: false
    },
    largeDiffRenderLimit: expect.objectContaining({ limited: false })
  })
  expect(readContents).toHaveBeenCalledWith({
    path: 'src/app.ts',
    status: 'modified',
    baseSha: refs.baseSha,
    headSha: refs.headSha
  })
})

it('reports an error, so the rows fallback shows, when GitLab sent no diff_refs', async () => {
  const readContents = vi.fn(async () => textContents)
  for (const missing of [{}, { baseSha: refs.baseSha }, { headSha: refs.headSha }]) {
    const loaded = await loadGitLabMRFileDiff({ file: modified, refs: missing, readContents })
    expect(loaded.error).toBe('Diff unavailable because the merge request commit SHAs are missing.')
  }
  expect(readContents).not.toHaveBeenCalled()
})

it('reports the read error, so the rows fallback shows, when contents cannot be read', async () => {
  const readContents = vi.fn(async () => {
    throw new Error('glab: HTTP 404')
  })
  const loaded = await loadGitLabMRFileDiff({ file: modified, refs, readContents })
  expect(loaded.error).toContain('HTTP 404')
})

it('shows a file GitLab flags binary as binary without reading it', async () => {
  const readContents = vi.fn(async () => textContents)
  const file: GitLabMRFile = { ...modified, isBinary: true, binary: true, diff: undefined }
  const loaded = await loadGitLabMRFileDiff({ file, refs, readContents })
  expect(loaded.result.kind).toBe('binary')
  expect(loaded.error).toBeUndefined()
  expect(readContents).not.toHaveBeenCalled()
})

it('reads a file with no diff and no binary flag, as the changes route and pure renames send', async () => {
  const readContents = vi.fn(async () => ({
    ...textContents,
    original: 'same\n',
    modified: 'same\n'
  }))
  const file: GitLabMRFile = {
    path: 'src/new.ts',
    oldPath: 'src/old.ts',
    status: 'renamed',
    additions: 0,
    deletions: 0,
    isBinary: true
  }
  const loaded = await loadGitLabMRFileDiff({ file, refs, readContents })
  expect(loaded.result).toMatchObject({ kind: 'text', originalContent: 'same\n' })
  expect(readContents).toHaveBeenCalledWith(expect.objectContaining({ oldPath: 'src/old.ts' }))
})

it('limits a side GitLab could not send in full instead of drawing it', async () => {
  const readContents = vi.fn(async () => ({
    ...textContents,
    modified: '',
    modifiedTooLarge: true
  }))
  const file: GitLabMRFile = { ...modified, isBinary: true, diff: undefined }
  const loaded = await loadGitLabMRFileDiff({ file, refs, readContents })
  expect(loaded.largeDiffRenderLimit).toMatchObject({ limited: true })
})

it('picks the patch fallback for an over-limit file with a patch, and the read-error fallback when the read failed', async () => {
  const readContents = vi.fn(async () => ({
    ...textContents,
    modified: '',
    modifiedTooLarge: true
  }))
  const { largeDiffRenderLimit } = await loadGitLabMRFileDiff({
    file: modified,
    refs,
    readContents
  })
  const section = { loading: false, collapsed: false, largeDiffRenderLimit }
  expect(getGitLabFileFallbackKind(section, modified.diff)).toBe('patch')
  expect(getGitLabFileFallbackKind(section, '')).toBeNull()
  expect(getGitLabFileFallbackKind({ ...section, collapsed: true }, modified.diff)).toBeNull()
  expect(getGitLabFileFallbackKind({ ...section, error: 'HTTP 404' }, modified.diff)).toBe(
    'read-error'
  )
})

it('drops both file bodies for an over-limit file and keeps them for a normal one', async () => {
  const overLimit = await loadGitLabMRFileDiff({
    file: modified,
    refs,
    readContents: async () => ({ ...textContents, modifiedTooLarge: true })
  })
  expect(overLimit.result).toMatchObject({ originalContent: '', modifiedContent: '' })
  expect(
    getGitLabFileFallbackKind(
      { loading: false, collapsed: false, largeDiffRenderLimit: overLimit.largeDiffRenderLimit },
      modified.diff
    )
  ).toBe('patch')
  const normal = await loadGitLabMRFileDiff({
    file: modified,
    refs,
    readContents: async () => textContents
  })
  expect(normal.result).toMatchObject({ originalContent: 'old\n', modifiedContent: 'new\n' })
})
