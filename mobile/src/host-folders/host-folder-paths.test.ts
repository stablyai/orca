import { describe, expect, it } from 'vitest'
import type { HostDirectory } from './host-directory-read'
import {
  hostChildPath,
  hostFolderName,
  hostHomeRelativePath,
  hostParentPath,
  isHostDriveList
} from './host-folder-paths'

function dir(resolvedPath: string, pathFlavor: 'posix' | 'win32'): HostDirectory {
  return { resolvedPath, pathFlavor, entries: [] }
}

describe('host folder paths', () => {
  it('reads paths under the host home with ~, spelled with the host separator', () => {
    expect(hostHomeRelativePath('/Users/k/code/acme', '/Users/k')).toBe('~/code/acme')
    expect(hostHomeRelativePath('/Users/k', '/Users/k')).toBe('~')
    expect(hostHomeRelativePath('C:\\Users\\k\\source\\repos', 'C:\\Users\\k')).toBe(
      '~\\source\\repos'
    )
    // A POSIX name may contain a backslash; it isn't a separator there.
    expect(hostHomeRelativePath('/Users/k/a\\b', '/Users/k')).toBe('~/a\\b')
    // A sibling that only shares the home's prefix is not inside it.
    expect(hostHomeRelativePath('/Users/k2/code', '/Users/k')).toBe('/Users/k2/code')
    expect(hostHomeRelativePath('D:\\code', 'C:\\Users\\k')).toBe('D:\\code')
  })

  it('walks up to the Windows drive list and stops at a root', () => {
    expect(hostParentPath(dir('C:\\Users\\k', 'win32'))).toBe('C:\\Users')
    expect(hostParentPath(dir('C:\\', 'win32'))).toBe('/')
    expect(hostParentPath(dir('\\\\server\\share\\projects', 'win32'))).toBe('\\\\server\\share')
    expect(hostParentPath(dir('\\\\server', 'win32'))).toBe('/')
    expect(hostParentPath(dir('/', 'win32'))).toBeNull()
    expect(hostParentPath(dir('/home/k', 'posix'))).toBe('/home')
    expect(hostParentPath(dir('/', 'posix'))).toBeNull()
  })

  it('opens a drive from the drive list and joins with the host separator', () => {
    const drives = dir('/', 'win32')
    expect(isHostDriveList(drives)).toBe(true)
    expect(hostChildPath(drives, 'D:\\')).toBe('D:\\')
    expect(hostChildPath(dir('C:\\Users\\k', 'win32'), 'repos')).toBe('C:\\Users\\k\\repos')
    expect(hostChildPath(dir('\\\\server\\share', 'win32'), 'projects')).toBe(
      '\\\\server\\share\\projects'
    )
    expect(hostChildPath(dir('/home/k', 'posix'), 'repos')).toBe('/home/k/repos')
    expect(isHostDriveList(dir('/', 'posix'))).toBe(false)
    // A POSIX name may hold a backslash; a Windows path splits on it.
    expect(hostFolderName(dir('/home/k/a\\b', 'posix'))).toBe('a\\b')
    expect(hostFolderName(dir('C:\\Users\\k\\repos', 'win32'))).toBe('repos')
  })
})
