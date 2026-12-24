import { describe, expect, it } from 'vitest'
import {
  absolutePathBasename,
  basename,
  dirname,
  getRelativePathInsideRoot,
  joinGitFilePath,
  joinHostRelativeFilePath,
  joinPath
} from './path'

describe('absolutePathBasename', () => {
  it('keeps backslashes in POSIX file names', () => {
    expect(absolutePathBasename('/repo/src/foo\\bar.ts')).toBe('foo\\bar.ts')
  })

  it('splits Windows drive and UNC paths on either separator', () => {
    expect(absolutePathBasename('C:\\repo\\src/file.ts')).toBe('file.ts')
    expect(absolutePathBasename('\\\\server\\share\\file.ts')).toBe('file.ts')
  })
})

describe('joinPath', () => {
  it('joins onto a Windows drive root returned by dirname', () => {
    expect(joinPath(dirname('C:\\README.md'), 'image.png')).toBe('C:/image.png')
  })
})

describe('getRelativePathInsideRoot', () => {
  it('matches a decomposed root against a composed file path', () => {
    // Case-only comparison missed macOS NFD roots containing NFC files (#10832).
    const composed = '/Users/ada/프로젝트'
    expect(getRelativePathInsideRoot(`${composed}/Docs/Plan.md`, composed.normalize('NFD'))).toBe(
      'Docs/Plan.md'
    )
  })
})

it('joins POSIX names without merging literal-backslash identities', () => {
  const root = '/native/repo\\root'
  expect(joinPath(root, 'a\\b.txt')).toBe(`${root}/a\\b.txt`)
  expect(joinPath(root, 'a/b.txt')).toBe(`${root}/a/b.txt`)
})

it('treats a backslash as a name character only in absolute POSIX paths', () => {
  // Duplicate, rename and move rebuild the target from dirname/basename (#58604).
  const file = '/home/u/report\\draft.txt'
  expect(joinPath(dirname(file), basename(file))).toBe(file)
  expect(dirname('/home/u\\v/a.txt')).toBe('/home/u\\v')
  expect(dirname('C:\\a\\b.txt')).toBe('C:\\a')
  expect(dirname('\\\\wsl.localhost\\Ubuntu\\home\\a.txt')).toBe('\\\\wsl.localhost\\Ubuntu\\home')
  expect(dirname('//wsl.localhost/Ubuntu/home/a.txt')).toBe('//wsl.localhost/Ubuntu/home')
  expect(dirname('docs\\a.ts')).toBe('docs')
})

describe('joinGitFilePath', () => {
  it('names a file under a WSL worktree the way the share lists it', () => {
    const root = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`
    expect(joinGitFilePath(root, 'docs/What is this?.md')).toBe(
      `${root}\\docs\\What is this\uF03F.md`
    )
  })

  it.each([
    ['C:\\Users\\u\\repo', 'docs/what?.md'],
    [String.raw`\\server\share\repo`, 'docs/what?.md'],
    ['/home/u/repo', 'docs/what?.md']
  ])('joins under %s as joinPath does', (root, gitPath) => {
    expect(joinGitFilePath(root, gitPath)).toBe(joinPath(root, gitPath))
  })
})

describe('joinHostRelativeFilePath', () => {
  const wslRoot = String.raw`\\wsl.localhost\Ubuntu\home\u\repo`

  it.each([
    ['sub\\new?.md', `${wslRoot}\\sub\\new\uF03F.md`],
    ['sub/new?.md', `${wslRoot}\\sub\\new\uF03F.md`],
    ['sub\\deeper\\new.md', `${wslRoot}\\sub\\deeper\\new.md`]
  ])('joins %s under a WSL worktree', (relativePath, joined) => {
    expect(joinHostRelativeFilePath(wslRoot, relativePath)).toBe(joined)
  })

  it.each([
    ['C:\\Users\\u\\repo', 'sub\\new.md'],
    ['/home/u/repo', 'sub\\new.md']
  ])('joins under %s as joinPath does', (root, relativePath) => {
    expect(joinHostRelativeFilePath(root, relativePath)).toBe(joinPath(root, relativePath))
  })
})
