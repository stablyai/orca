import { describe, expect, it } from 'vitest'
import { isWindowsFileLinkHost } from '../../../../../../shared/file-links/file-uri-path'
import {
  extractTerminalFileLinkReadings,
  extractTerminalFileLinks
} from '../../../../../../shared/terminal/links/terminal-links'
import {
  resolveFileLinkPath,
  resolveFileLinkTarget,
  type FileLinkHost
} from './terminal-file-link-target'
import { repoRootFileLinkHost } from './terminal-file-link-repo-root'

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

describe('repoRootFileLinkHost', () => {
  const resolveDiffHeader = (lineText: string, host: FileLinkHost) => {
    const [link] = extractTerminalFileLinkReadings(
      lineText,
      isWindowsFileLinkHost(host.cwd ?? '', host.worktreePath)
    ).repoRootGuesses
    const repoRootHost = repoRootFileLinkHost(host)
    return repoRootHost && link ? resolveFileLinkPath(link, repoRootHost) : null
  }

  it('resolves a git diff header path from the workspace root, not a subdirectory cwd', () => {
    const host = { cwd: '/w/repo/pkg', worktreeId: 'wt', worktreePath: '/w/repo' }
    expect(resolveDiffHeader('+++ b/src/app.ts', host)).toEqual(at('/w/repo/src/app.ts'))
  })

  it('maps a Git Bash cwd onto the Windows workspace before choosing its root', () => {
    const host = { cwd: '/c/repo/pkg', worktreeId: 'wt', worktreePath: 'C:\\repo' }
    expect(resolveDiffHeader('--- a/src/app.ts', host)).toEqual(at('C:/repo/src/app.ts'))
  })

  it('offers no root once the cwd leaves the workspace', () => {
    const host = { cwd: '/w/other/pkg', worktreeId: 'wt', worktreePath: '/w/repo' }
    expect(resolveDiffHeader('+++ b/src/app.ts', host)).toBeNull()
  })
})
