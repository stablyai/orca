import { describe, expect, it } from 'vitest'
import { notePathFromWorkspace } from './note-path-from-workspace'

describe('notePathFromWorkspace', () => {
  it.each([
    ['inside a POSIX or SSH folder', '/tasks/fix', '/tasks/fix/repo-a', 'repo-a/src/a.ts'],
    [
      'beside the folder, sharing its prefix',
      '/tasks/fix',
      '/tasks/fix-a',
      '/tasks/fix-a/src/a.ts'
    ],
    ['inside a Windows folder', 'C:\\tasks\\fix', 'c:\\tasks\\fix\\repo-a', 'repo-a/src/a.ts'],
    ['on another Windows drive', 'C:\\tasks\\fix', 'D:\\repo-a', 'D:\\repo-a\\src\\a.ts'],
    [
      'inside a WSL folder, named by the other UNC alias',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\fix',
      '\\\\wsl$\\Ubuntu\\home\\me\\fix\\repo-a',
      'repo-a/src/a.ts'
    ],
    [
      'elsewhere in the distro',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\fix',
      '\\\\wsl.localhost\\Ubuntu\\srv\\repo-a',
      '/srv/repo-a/src/a.ts'
    ],
    [
      'on a Windows drive, for a WSL folder',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\fix',
      'C:\\repo-a',
      '/mnt/c/repo-a/src/a.ts'
    ]
  ])('names a file of a repo %s', (_, workspacePath, repoPath, expected) => {
    expect(notePathFromWorkspace(workspacePath, repoPath, 'src/a.ts')).toBe(expected)
  })
})
