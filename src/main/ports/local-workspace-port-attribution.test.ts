import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import { attributePortToWorkspace, enrichPort } from './local-workspace-port-attribution'
import {
  MAX_PORT_SCAN_COMMAND_LINE_CHARS,
  boundDarwinPsLine,
  boundPortScanCommandLine
} from './port-scan-command-protocol'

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

describe('boundPortScanCommandLine and boundDarwinPsLine', () => {
  it('leaves short command lines unchanged and bounds oversized Java classpaths without losing attribution paths', () => {
    const shortCmd = '/usr/bin/java -classpath /work/demo/classes com.example.Main'
    expect(boundPortScanCommandLine(shortCmd)).toBe(shortCmd)

    const fillerJars = Array.from(
      { length: 1_800 },
      (_, i) => `/Users/dev/.m2/repository/com/example/lib-${i}/1.0.0/lib-${i}.jar`
    ).join(':')
    const javaHeadCmd = `/usr/bin/java -Xmx4g -classpath /work/demo/target/classes:${fillerJars} com.example.Main`
    const boundedHead = boundPortScanCommandLine(javaHeadCmd)
    expect(javaHeadCmd.length).toBeGreaterThan(100_000)
    expect(boundedHead.length).toBeLessThanOrEqual(MAX_PORT_SCAN_COMMAND_LINE_CHARS)
    expect(
      attributePortToWorkspace({ commandLine: boundedHead }, [workspace('demo', '/work/demo')])
        ?.worktreeId
    ).toBe('demo')

    const javaTailCmd = `/usr/bin/java -Xmx4g -classpath ${fillerJars} -Dapp.root=/work/demo com.example.Main`
    const boundedTail = boundPortScanCommandLine(javaTailCmd)
    expect(boundedTail.length).toBeLessThanOrEqual(MAX_PORT_SCAN_COMMAND_LINE_CHARS)
    expect(
      attributePortToWorkspace({ commandLine: boundedTail }, [workspace('demo', '/work/demo')])
        ?.worktreeId
    ).toBe('demo')

    const psPrefix = '  4242 Thu Sep  3 16:02:01 2026 '
    const boundedPs = boundDarwinPsLine(`${psPrefix}${javaTailCmd}`)
    expect(boundedPs.startsWith(psPrefix)).toBe(true)
    expect(boundedPs.length - psPrefix.length).toBeLessThanOrEqual(MAX_PORT_SCAN_COMMAND_LINE_CHARS)
  })

  it('hard-caps oversized non-classpath command lines while keeping head and tail boundaries', () => {
    const payload = 'x'.repeat(120_000)
    const cmd = `/usr/bin/java -Dblob=${payload} -Dapp.root=/work/demo com.example.Main`
    const bounded = boundPortScanCommandLine(cmd)
    expect(bounded.length).toBeLessThanOrEqual(MAX_PORT_SCAN_COMMAND_LINE_CHARS)
    expect(bounded.startsWith('/usr/bin/java')).toBe(true)
    expect(
      attributePortToWorkspace({ commandLine: bounded }, [workspace('demo', '/work/demo')])
        ?.worktreeId
    ).toBe('demo')
  })

  it('does not create a false-positive path match when truncating inside a jar path', () => {
    const prefix = `/Users/dev/.m2/repo/work/demo-lib-${'a'.repeat(500)}/work/demo/classes`
    const filler = Array.from({ length: 1_500 }, (_, i) => `/Users/dev/.m2/repo/jar-${i}.jar`).join(
      ':'
    )
    const cmd = `/usr/bin/java -classpath ${filler}:${prefix} com.example.Main`
    const bounded = boundPortScanCommandLine(cmd)
    expect(bounded.length).toBeLessThanOrEqual(MAX_PORT_SCAN_COMMAND_LINE_CHARS)
    expect(
      attributePortToWorkspace({ commandLine: bounded }, [workspace('demo', '/work/demo')])
    ).toBeUndefined()
  })
})

describe('enrichPort container detection', () => {
  it.each([
    ['com.docker.backend', '', 'container'],
    ['java', '/Applications/com.containerd/bin/daemon', 'container'],
    ['containerd-shim', '', 'container'],
    ['java', 'foo.com.docker.backend.bar', 'container'],
    ['java', 'com.docker.backend-helper', 'container'],
    ['java', 'a.bcom.c.com.d.backend', 'container'],
    ['java', 'com.backend', 'external'],
    ['java', 'xcom.docker.backend', 'external'],
    ['java', 'com.docker.backendx', 'external'],
    ['java', 'a.bcom.c.backend', 'external']
  ])('classifies %s (%s) as %s', (processName, commandLine, expected) => {
    const port = { host: '127.0.0.1', port: 8080, processName, commandLine }
    expect(enrichPort({ port, owner: undefined }, undefined).kind).toBe(expected)
  })

  it('classifies a 120 KB dot-separated non-container command line as external', () => {
    const port = {
      host: '127.0.0.1',
      port: 8080,
      processName: 'java',
      commandLine: `/usr/bin/java -classpath ${'com.a.b.'.repeat(15_000)}x`
    }
    expect(enrichPort({ port, owner: undefined }, undefined).kind).toBe('external')
  })
})
