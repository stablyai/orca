import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import { attributePortToWorkspace, enrichPort } from './local-workspace-port-attribution'

const proc = vi.hoisted(() => ({ cmdline: '' }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  readdir: async (path: string) => (path === '/proc' ? ['123'] : ['4']),
  readlink: async (path: string) => (path === '/proc/123/fd/4' ? 'socket:[42]' : '/outside'),
  readFile: async (path: string) => {
    if (path === '/proc/net/tcp') {
      return 'sl local_address\n0: 0100007F:1F90 00000000:0000 0A 0:0 0:0 0 0 0 42\n'
    }
    return path === '/proc/123/cmdline' ? proc.cmdline : ''
  }
}))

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

  it.each([
    [['python', '-m', 'http.server', '--directory', '/work/demo copy'], 'external'],
    [['python', '-m', 'http.server', '--directory=/work/demo copy'], 'external'],
    [['python', '--directory', '/srv/archive:/work/demo'], 'external'],
    [['node', '/work/demo:alt/server.js'], 'alt'],
    [['node', '-r', '/work/demo(old)/setup.js', 'server.js'], 'external'],
    [['nginx', '-c', '/work/demo(old)/nginx.conf'], 'external'],
    [['nginx', '-p', '/srv/archive:/work/demo'], 'external'],
    [['python3', '-c', "import os; os.chdir('/work/demo')"], 'demo'],
    [['node', '-e', "// don't fail\nrequire('/work/demo/app.js')"], 'demo'],
    [['node', '-e', "require('/work/demo copy/app.js')"], 'external'],
    [['java', '-cp', '/work/demo:/opt/lib', 'Main'], 'demo'],
    [['CLASSPATH=/opt/lib:/work/demo', 'java', 'Main'], 'demo'],
    [['java', '-cp', '/work/demo copy:/opt/lib', 'Main'], 'external']
  ] as const)('preserves Linux argv boundaries for %j', async (args, expected) => {
    setPlatform('linux')
    proc.cmdline = [...args, ''].join('\0')
    const { ports } = await scanPlatformListeningPorts({ requireMetadata: true })
    const [port] = ports
    const owner = attributePortToWorkspace(port, [
      workspace('demo', '/work/demo'),
      workspace('alt', '/work/demo:alt')
    ])
    const result = enrichPort({ port, owner }, undefined)
    expect(result.kind === 'workspace' ? result.owner.worktreeId : result.kind).toBe(expected)
  })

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
