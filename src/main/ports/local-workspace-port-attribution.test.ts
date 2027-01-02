import type * as FsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import {
  attributePortsToWorkspaces,
  attributePortToWorkspace,
  enrichPort,
  normalizeWorkspacePortProbes
} from './local-workspace-port-attribution'
import { compactPosixClasspathCommandLine, DarwinPsOutput } from './port-scan-command-line'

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

describe('enrichPort container classification', () => {
  it.each([
    [
      'docker backend',
      'com.docker.backend',
      '/Applications/Docker.app/Contents/MacOS/com.docker.backend',
      'container'
    ],
    [
      'uppercase orbstack backend',
      'helper',
      '/Applications/OrbStack.app/COM.ORBSTACK.BACKEND --serve',
      'container'
    ],
    ['64-char dotted backend name', 'helper', `com.${'a'.repeat(64)}.backend`, 'container'],
    ['65-char dotted backend name', 'helper', `com.${'a'.repeat(65)}.backend`, 'external'],
    ['containerd shim', 'containerd-shim', '/usr/bin/containerd-shim', 'container'],
    ['bare com.backend', 'java', 'com.backend', 'external']
  ])('classifies %s', (_label, processName, commandLine, expectedKind) => {
    const port = { host: '127.0.0.1', port: 8080, processName, commandLine }
    expect(enrichPort({ port, owner: undefined }, undefined).kind).toBe(expectedKind)
  })
})

describe('lossless POSIX classpath compaction and streaming Darwin ps output', () => {
  const realPlatform = process.platform
  const setPlatform = (platform: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  }
  afterEach(() => setPlatform(realPlatform))

  it('drops unmatchable classpath jars while keeping workspace paths anywhere', () => {
    setPlatform('darwin')
    const workspaces = [workspace('demo', '/work/demo')]
    const cp = Array.from(
      { length: 1200 },
      (_, i) => `/Users/dev/Library/Application Support/JetBrains/dep-${i}/lib-${i}.jar`
    ).join(':')

    // A workspace path sitting mid-command past 60 KB (between two huge classpaths) must survive.
    const midCmd = [
      '/usr/bin/java',
      `-classpath ${cp}`,
      '-Dapp.home=/work/demo',
      '-Durl=http://localhost:8080',
      `-Dextra=${cp}`,
      'com.example.Server'
    ].join(' ')
    const compacted = compactPosixClasspathCommandLine(midCmd)
    expect(compacted.length).toBeLessThan(1_024)
    expect(compacted).toContain('http://localhost:8080')
    expect(attributePortToWorkspace({ commandLine: compacted }, workspaces)?.worktreeId).toBe(
      'demo'
    )

    // A container token inside a large classpath must still classify identically.
    const containerCmd = `/usr/bin/java -cp ${cp}:/opt/container-runtime/api.jar:${cp} Main`
    const compactedContainer = compactPosixClasspathCommandLine(containerCmd)
    expect(compactedContainer.length).toBeLessThan(1_024)
    const port = {
      host: '127.0.0.1',
      port: 8080,
      processName: 'java',
      commandLine: compactedContainer
    }
    expect(enrichPort({ port, owner: undefined }, undefined).kind).toBe('container')
  })

  it('preserves Linux NUL boundaries when compacting oversized classpaths', () => {
    setPlatform('linux')
    const workspaces = [workspace('demo', '/work/demo')]
    const filler = Array.from({ length: 2000 }, (_, i) => `/m2/dep-${i}.jar`).join(':')

    const linuxCopy = compactPosixClasspathCommandLine(
      `node\0/work/demo copy/server.js\0-cp\0${filler}\0--other`
    )
    expect(linuxCopy.length).toBeLessThan(512)
    expect(attributePortToWorkspace({ commandLine: linuxCopy }, workspaces)).toBeUndefined()

    const linuxMid = compactPosixClasspathCommandLine(
      `java\0-cp\0${filler}\0--root=/work/demo/app\0-cp\0${filler}\0Main`
    )
    expect(linuxMid.length).toBeLessThan(512)
    expect(attributePortToWorkspace({ commandLine: linuxMid }, workspaces)?.worktreeId).toBe('demo')
  })

  it('streams Darwin ps lines identically across chunk splits and rejects incomplete lines', () => {
    const filler = Array.from({ length: 2400 }, (_, i) => `/m2/dep-${i}.jar`).join(':')
    const javaCmd = `/usr/bin/java -classpath ${filler} -Dcfg=/work/demo/app.yml com.example.Main`
    const javaLine = `  202 Thu Sep  3 16:02:01 2026 ${javaCmd}`
    const raw = ['  101 Thu Sep  3 16:02:01 2026 node server.js', javaLine, ''].join('\n')

    const whole = new DarwinPsOutput()
    whole.write(raw)
    const expected = whole.finish()

    // Split inside pid+lstart, across the compaction threshold, and mid-jar path.
    const splitPoints = [10, 22, 4100, 8190, 8205, 40_000, 80_000]
    const chunked = new DarwinPsOutput()
    let prev = 0
    for (const next of splitPoints) {
      chunked.write(raw.slice(prev, next))
      prev = next
    }
    chunked.write(raw.slice(prev))
    expect(chunked.finish()).toBe(expected)

    const lines = expected.trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('  101 Thu Sep  3 16:02:01 2026 node server.js')
    expect(lines[1].length).toBeLessThan(512)
    expect(lines[1]).toContain('202 Thu Sep  3 16:02:01 2026 /usr/bin/java')
    expect(lines[1]).toContain('-Dcfg=/work/demo/app.yml')

    const incomplete = new DarwinPsOutput()
    incomplete.write('  101 Thu Sep  3 16:02:01 2026 node server.js')
    expect(() => incomplete.finish()).toThrow('Incomplete port scan observation.')
  })

  it('reuses attribution across sockets of the same PID only when metadata matches', () => {
    const probes = normalizeWorkspacePortProbes([
      workspace('alpha', '/work/alpha'),
      workspace('beta', '/work/beta')
    ])
    const attributed = attributePortsToWorkspaces(
      [
        { host: '127.0.0.1', port: 8080, pid: 500, cwd: '/work/alpha' },
        { host: '127.0.0.1', port: 8081, pid: 500, cwd: '/work/alpha' },
        { host: '127.0.0.1', port: 8082, pid: 500, cwd: '/work/beta' },
        { host: '127.0.0.1', port: 9000, pid: 600, processName: 'com.docker.backend' },
        { host: '127.0.0.1', port: 9001, pid: 600, processName: 'com.docker.backend' }
      ],
      probes
    )
    expect(attributed.map((row) => row.owner?.worktreeId)).toEqual([
      'alpha',
      'alpha',
      'beta',
      undefined,
      undefined
    ])
    expect(attributed.slice(3).map((row) => enrichPort(row, undefined).kind)).toEqual([
      'container',
      'container'
    ])
  })
})
