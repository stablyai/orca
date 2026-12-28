import { afterEach, describe, expect, it } from 'vitest'
import {
  attributePortToNormalizedWorkspaces,
  attributePortToWorkspace,
  enrichPort
} from './local-workspace-port-attribution'
import { WorkspacePortPathIndex } from './workspace-port-path-index'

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

  it('keeps spaces inside double-quoted Windows command paths', () => {
    setPlatform('win32')
    const demo = { worktree: workspace('demo', 'C:\\work\\demo'), normalizedPath: 'c:/work/demo' }
    const copy = {
      worktree: workspace('copy', 'C:\\work\\demo copy'),
      normalizedPath: 'c:/work/demo copy'
    }
    const index = new WorkspacePortPathIndex([demo])
    const demoPort = { commandLine: 'node "C:\\work\\demo\\server.js"' }
    const copyPort = { commandLine: 'node "C:\\work\\demo copy\\server.js"' }
    const directory = { commandLine: 'python -m http.server "--directory=C:\\work\\demo copy"' }
    const unquoted = { commandLine: 'node C:\\work\\demo --watch' }

    expect(attributePortToNormalizedWorkspaces(copyPort, index)).toBeUndefined()
    expect(attributePortToNormalizedWorkspaces(directory, index)).toBeUndefined()
    expect(attributePortToNormalizedWorkspaces(unquoted, index)?.probe.id).toBe('demo')
    expect(attributePortToNormalizedWorkspaces(demoPort, index)?.probe.id).toBe('demo')
    expect(
      attributePortToNormalizedWorkspaces({ commandLine: 'node "C:\\work\\demo"' }, index)?.probe.id
    ).toBe('demo')
    const both = new WorkspacePortPathIndex([demo, copy])
    expect(attributePortToNormalizedWorkspaces(copyPort, both)?.probe.id).toBe('copy')
  })

  it('only closes a Windows argument after an even number of backslashes', () => {
    setPlatform('win32')
    const index = new WorkspacePortPathIndex([
      { worktree: workspace('demo', 'C:\\work\\demo'), normalizedPath: 'c:/work/demo' }
    ])
    const escaped = { commandLine: 'node "label\\" C:\\work\\demo copy"' }
    const closed = { commandLine: 'node "label\\\\" C:\\work\\demo --watch' }

    expect(attributePortToNormalizedWorkspaces(escaped, index)).toBeUndefined()
    expect(attributePortToNormalizedWorkspaces(closed, index)?.probe.id).toBe('demo')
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
