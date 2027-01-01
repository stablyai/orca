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
    [['node', '/work/demo copy/node_modules/.bin/vite'], undefined],
    [['node', "/work/demo's Bakery/serve.cjs"], undefined],
    [['python', '-m', 'http.server', '--directory=/work/demo"2"'], undefined],
    [['python', '-m', 'http.server', '--directory=/work//demo (copy)'], undefined],
    [['env', 'ROOT=/work/demo copy', 'node', '/work/demo/server.js'], 'demo'],
    [['node', '/work/demo', 'copy'], 'demo'],
    [['bash', '-lc', 'cd /work/demo && npm start'], 'demo'],
    [['sh', '-c', '/usr/bin/vite /work/demo --port 3000'], 'demo'],
    [['docker', 'run', '-v', '/work/demo:/app'], 'demo'],
    [['java', '-Dp=/work/demo:/x', 'Main'], 'demo'],
    [['node', 'run.js', '{"root":"/work/demo"}'], 'demo'],
    [['nginx: master process nginx -c /work/demo/nginx.conf'], 'demo'],
    [['node', '/outside/s.js', '-e', '/work/demo(old)/config'], undefined],
    [['nginx', '-c', 'conf(/work/demo)/nginx.conf'], undefined]
  ])('finds the workspace a Linux process serves from its arguments %j', async (args, owner) => {
    setPlatform('linux')
    proc.cmdline = `${args.join('\0')}\0\0`
    const { ports } = await scanPlatformListeningPorts({ requireMetadata: true })
    expect(attributePortToWorkspace(ports[0], [workspace('demo', '/work/demo')])?.worktreeId).toBe(
      owner
    )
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
