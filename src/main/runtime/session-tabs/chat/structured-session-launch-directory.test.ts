import { describe, expect, it } from 'vitest'
import { launchDirectoryInsideWorkspace } from './structured-session-launch-directory'

describe('launchDirectoryInsideWorkspace', () => {
  it('runs a chat in a folder inside the workspace and refuses one outside it', () => {
    const root = 'C:\\Users\\me\\Coursework'
    expect(launchDirectoryInsideWorkspace(root, 'C:/Users/me/Coursework/pipeline/stage4', false)).toBe(
      'C:/Users/me/Coursework/pipeline/stage4'
    )
    expect(
      launchDirectoryInsideWorkspace(root, 'c:\\users\\me\\coursework', false)
    ).toBeUndefined()
    expect(launchDirectoryInsideWorkspace(root, undefined, true)).toBe(root)
    expect(() => launchDirectoryInsideWorkspace(root, 'C:\\Users\\me\\Other', false)).toThrow()
    expect(() =>
      launchDirectoryInsideWorkspace('/home/me/repo', '/home/me/repo-sibling/x', false)
    ).toThrow()
  })

  it('refuses a folder that leaves the workspace through a dot segment', () => {
    expect(() =>
      launchDirectoryInsideWorkspace('/home/me/repo', '/home/me/repo/../outside', false)
    ).toThrow()
    expect(() =>
      launchDirectoryInsideWorkspace('C:\\Users\\me\\repo', 'C:\\Users\\me\\repo\\..\\x', false)
    ).toThrow()
    expect(() =>
      launchDirectoryInsideWorkspace('/home/me/repo', '/home/me/repo/./a', false)
    ).toThrow()
  })
})
