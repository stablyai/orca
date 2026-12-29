import { afterEach, describe, expect, it } from 'vitest'
import { attributePortToWorkspace, enrichPort } from './local-workspace-port-attribution'

function workspace(id: string, path: string) {
  return { id, repoId: 'repo', displayName: id, path }
}

describe('attributePortToWorkspace with a filesystem-root workspace', () => {
  const root = workspace('root', '/')

  it('prefers a deeper workspace and rejects sibling prefixes', () => {
    const workspaces = [root, workspace('project', '/tmp/project')]
    expect(attributePortToWorkspace({ cwd: '/tmp/project/src' }, workspaces)?.worktreeId).toBe(
      'project'
    )
    expect(attributePortToWorkspace({ cwd: '/tmp/project2' }, workspaces)?.worktreeId).toBe('root')
    expect(attributePortToWorkspace({ cwd: '/ab' }, [workspace('a', '/a')])).toBeUndefined()
  })
})

describe('attributePortToWorkspace path separators', () => {
  const realPlatform = process.platform
  const setPlatform = (platform: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  }
  afterEach(() => setPlatform(realPlatform))

  it('keeps a literal backslash in a POSIX workspace path distinct from a slash path', () => {
    setPlatform('linux')
    const workspaces = [
      workspace('literal', '/tmp/proj\\ect'),
      workspace('nested', '/tmp/proj/ect')
    ]
    expect(attributePortToWorkspace({ cwd: '/tmp/proj\\ect/src' }, workspaces)?.worktreeId).toBe(
      'literal'
    )
    expect(attributePortToWorkspace({ cwd: '/tmp/proj/ect/src' }, workspaces)?.worktreeId).toBe(
      'nested'
    )
    expect(
      attributePortToWorkspace({ commandLine: 'node /tmp/proj/ect/server.js' }, [workspaces[0]])
    ).toBeUndefined()
  })

  it('still folds separators and case on Windows', () => {
    setPlatform('win32')
    const workspaces = [workspace('repo', '/Repo/App')]
    expect(attributePortToWorkspace({ cwd: '/repo\\app\\src' }, workspaces)?.worktreeId).toBe(
      'repo'
    )
    expect(
      attributePortToWorkspace({ commandLine: 'node \\REPO\\app\\server.js' }, workspaces)
    ).toMatchObject({ worktreeId: 'repo', confidence: 'command' })
  })

  it('does not give a quoted Windows path with a space to the workspace it starts with', () => {
    setPlatform('win32')
    const workspaces = [workspace('demo', '/work/demo')]
    const owner = (commandLine: string) =>
      attributePortToWorkspace({ commandLine }, workspaces)?.worktreeId

    expect(owner('node "\\work\\demo copy\\server.js"')).toBeUndefined()
    expect(owner('python -m http.server "--directory=\\work\\demo copy"')).toBeUndefined()
    expect(owner('node "\\work\\demo\\server.js"')).toBe('demo')
    expect(owner('"C:\\Program Files\\node.exe" \\work\\demo --watch')).toBe('demo')
    expect(owner(`python -c "import os; os.chdir(r'\\work\\demo')"`)).toBe('demo')
  })
})

describe('enrichPort process label', () => {
  it.each([
    ['web-app', 'web-app'],
    ['node server.js --token=secret', 'node'],
    ['TOKEN=secret', 'node'],
    ['Electron', 'node']
  ])('shows a node title but never its arguments: %s', (commandLine, expected) => {
    const port = { host: '127.0.0.1', port: 3000, processName: 'node', commandLine }
    expect(enrichPort({ port, owner: undefined }, undefined).processName).toBe(expected)
  })
})
