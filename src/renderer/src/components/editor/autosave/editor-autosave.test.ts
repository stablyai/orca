import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { joinGitFilePath } from '@/lib/path'
import { getOpenFilesForExternalFileChange } from './editor-autosave'

const wslRoot = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`
const nativeRoot = '/home/u/repo'

function openFile(filePath: string, id = filePath): OpenFile {
  return {
    id,
    filePath,
    relativePath: id,
    worktreeId: 'wt',
    language: 'markdown',
    isDirty: false,
    mode: 'edit'
  }
}

function matchedIds(worktreePath: string, relativePath: string, files: OpenFile[]): string[] {
  return getOpenFilesForExternalFileChange(files, {
    worktreeId: 'wt',
    worktreePath,
    relativePath
  }).map((file) => file.id)
}

describe('getOpenFilesForExternalFileChange', () => {
  it.each([
    {
      name: 'finds a WSL tab opened under the share name for a reserved character',
      root: wslRoot,
      gitPath: 'docs/What is this?.md',
      tabPath: joinGitFilePath(wslRoot, 'docs/What is this?.md'),
      matches: true
    },
    {
      name: 'finds a WSL tab whose name has a backslash',
      root: wslRoot,
      gitPath: 'a\\b.md',
      tabPath: joinGitFilePath(wslRoot, 'a\\b.md'),
      matches: true
    },
    {
      name: 'finds a WSL tab whose name has no reserved character',
      root: wslRoot,
      gitPath: 'docs/plain.md',
      tabPath: joinGitFilePath(wslRoot, 'docs/plain.md'),
      matches: true
    },
    {
      name: 'does not match another WSL file',
      root: wslRoot,
      gitPath: 'docs/What is this?.md',
      tabPath: joinGitFilePath(wslRoot, 'docs/What is that?.md'),
      matches: false
    },
    {
      name: 'finds a native tab whose name has a colon',
      root: nativeRoot,
      gitPath: 'docs/a:b.md',
      tabPath: `${nativeRoot}/docs/a:b.md`,
      matches: true
    }
  ])('$name', ({ root, gitPath, tabPath, matches }) => {
    expect(matchedIds(root, gitPath, [openFile(tabPath)])).toEqual(matches ? [tabPath] : [])
  })
})
