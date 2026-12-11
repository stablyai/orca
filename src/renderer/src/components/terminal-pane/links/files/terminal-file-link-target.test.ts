import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import {
  resolveFileLinkPath,
  resolveFileLinkTarget,
  type FileLinkHost
} from './terminal-file-link-target'

const at = (absolutePath: string, line: number | null = null, column: number | null = null) => ({
  absolutePath,
  line,
  column
})

describe('resolveFileLinkTarget', () => {
  const host: FileLinkHost = {
    cwd: '/Users/u/project',
    worktreeId: 'wt',
    worktreePath: '/Users/u/project'
  }
  const targetFor = (text: string, fileHost = host) => {
    const [link] = extractTerminalFileLinks(text)
    expect(link?.pathText).toBe(text)
    return resolveFileLinkTarget(link!, fileHost)
  }

  it('links a folder printed with a trailing slash like the same folder without one (#56346)', () => {
    expect(targetFor('/Users/u/Downloads/')).toEqual(targetFor('/Users/u/Downloads'))
  })

  it('limits a folder only its host can expand to a workspace root', () => {
    expect(
      targetFor('~/Downloads/', {
        ...host,
        homeOnHost: true,
        runtimeEnvironmentId: 'env-1'
      })
    ).toMatchObject({ absolutePath: '~/Downloads/', hostWorkspaceRootOnly: true })
  })
})

describe('resolveFileLinkPath', () => {
  it.each([
    ['((/E:/Users/u/p/index.html))', 'E:\\Users\\u\\p', [at('E:/Users/u/p/index.html')]],
    ['at /E:/a.js:12:5', 'E:\\Users\\u\\p', [at('E:/a.js', 12, 5)]],
    ['see /E:/ for files', 'E:\\Users\\u\\p', []]
  ])('reads %s on the host at %s', (text, cwd, expected) => {
    const host = { cwd, worktreeId: 'wt', worktreePath: cwd }
    expect(
      extractTerminalFileLinks(text, true).map((link) => resolveFileLinkPath(link, host))
    ).toEqual(expected)
  })
})
