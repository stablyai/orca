import { expect, it } from 'vitest'
import { splitPathForDisplay } from './editor-path-display'

it('splits display paths according to their path flavor', () => {
  expect.soft(splitPathForDisplay('/repo/docs\\guide.md')).toEqual({
    prefix: '/repo/',
    fileName: 'docs\\guide.md'
  })
  expect.soft(splitPathForDisplay('docs\\guide.md', 'posix')).toEqual({
    prefix: '',
    fileName: 'docs\\guide.md'
  })
  expect.soft(splitPathForDisplay('src/docs\\guide.md', 'posix')).toEqual({
    prefix: 'src/',
    fileName: 'docs\\guide.md'
  })
  expect.soft(splitPathForDisplay('C:\\repo/src\\guide.md')).toEqual({
    prefix: 'C:\\repo/src\\',
    fileName: 'guide.md'
  })
  expect.soft(splitPathForDisplay('\\\\server\\share\\guide.md')).toEqual({
    prefix: '\\\\server\\share\\',
    fileName: 'guide.md'
  })
  expect(splitPathForDisplay('src\\guide.md', 'windows')).toEqual({
    prefix: 'src\\',
    fileName: 'guide.md'
  })
})
