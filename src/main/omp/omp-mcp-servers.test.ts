import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readOmpMcpServers } from './omp-mcp-servers'

describe('readOmpMcpServers', () => {
  const dirs: string[] = []
  const tempDir = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('omits mcp.acpServers entries from forwarded servers on OMP >= 19.4.3 while reporting them as nativeNames', async () => {
    const root = tempDir('omp-mcp-acp-')
    const agentDir = join(root, 'agent')
    const cwd = join(root, 'project')
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(cwd, { recursive: true })

    writeFileSync(
      join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          nativeOne: {
            command: 'node',
            args: ['native.js'],
            instructions: 'Use carefully',
            timeout: 60000
          },
          withCwd: {
            command: 'node',
            args: ['cwd.js'],
            cwd: '/some/subdir'
          },
          forwardedOne: {
            command: 'npx',
            args: ['forwarded-mcp']
          },
          unlistedCwd: {
            command: 'node',
            args: ['unlisted-cwd.js'],
            cwd: '/other/subdir'
          }
        }
      })
    )

    writeFileSync(
      join(agentDir, 'config.yml'),
      [
        'mcp:',
        '  acpServers:',
        '    - nativeOne',
        '    - withCwd',
        '    - 123',
        '    - missing'
      ].join('\n')
    )

    const nested = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir },
      version: '19.4.3'
    })
    expect(nested.servers.map((server) => server.name)).toEqual(['forwardedOne'])
    expect(nested.nativeNames).toEqual(['nativeOne', 'withCwd'])

    // Dotted `mcp.acpServers` works too, and nested takes precedence when both are present.
    writeFileSync(
      join(agentDir, 'config.yml'),
      ['"mcp.acpServers":', '  - forwardedOne', '  - withCwd'].join('\n')
    )
    const dotted = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir },
      version: '19.5.0'
    })
    expect(dotted.servers.map((server) => server.name)).toEqual(['nativeOne'])
    expect(dotted.nativeNames).toEqual(['withCwd', 'forwardedOne'])

    writeFileSync(
      join(agentDir, 'config.yml'),
      ['mcp:', '  acpServers:', '    - nativeOne', '"mcp.acpServers":', '  - forwardedOne'].join(
        '\n'
      )
    )
    const precedence = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir },
      version: '19.4.3'
    })
    expect(precedence.servers.map((server) => server.name)).toEqual(['forwardedOne'])
    expect(precedence.nativeNames).toEqual(['nativeOne'])
  })

  it('ignores mcp.acpServers on OMP < 19.4.3 and keeps forwarding listed servers', async () => {
    const root = tempDir('omp-mcp-old-')
    const agentDir = join(root, 'agent')
    const cwd = join(root, 'project')
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(cwd, { recursive: true })

    writeFileSync(
      join(agentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          alpha: { command: 'npx', args: ['alpha-mcp'] },
          withCwd: { command: 'npx', args: ['cwd-mcp'], cwd: '/sub' }
        }
      })
    )
    writeFileSync(
      join(agentDir, 'config.yml'),
      ['mcp:', '  acpServers:', '    - alpha', '    - withCwd'].join('\n')
    )

    for (const version of ['18.12.6', '19.4.2']) {
      const result = await readOmpMcpServers({
        cwd,
        env: { PI_CODING_AGENT_DIR: agentDir },
        version
      })
      expect(result.servers.map((server) => server.name)).toEqual(['alpha'])
      expect(result.nativeNames).toEqual([])
    }
  })

  it('excludes disabled, project-disabled, and non-existent mcp.acpServers entries from both forwarded and nativeNames', async () => {
    const root = tempDir('omp-mcp-disabled-')
    const agentDir = join(root, 'agent')
    const cwd = join(root, 'project')
    mkdirSync(agentDir, { recursive: true })
    mkdirSync(join(cwd, '.omp'), { recursive: true })

    writeFileSync(
      join(agentDir, 'mcp.json'),
      JSON.stringify({
        disabledServers: ['byDisabledServers'],
        enabledServers: ['forcedEnabled'],
        mcpServers: {
          byDisabledServers: { command: 'npx', args: ['a'] },
          byDisabledExtension: { command: 'npx', args: ['b'] },
          byEnabledFalse: { command: 'npx', args: ['c'], enabled: false },
          forcedEnabled: { command: 'npx', args: ['d'], enabled: false, cwd: '/forced' },
          malformed: { cwd: '/no-command-or-url' }
        }
      })
    )
    writeFileSync(
      join(cwd, '.omp', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          projectOnly: { command: 'npx', args: ['proj'], cwd: '/proj' }
        }
      })
    )
    writeFileSync(
      join(agentDir, 'config.yml'),
      [
        'disabledExtensions:',
        '  - mcp:byDisabledExtension',
        'mcp:',
        '  enableProjectConfig: false',
        '  acpServers:',
        '    - byDisabledServers',
        '    - byDisabledExtension',
        '    - byEnabledFalse',
        '    - forcedEnabled',
        '    - projectOnly',
        '    - malformed',
        '    - doesNotExist'
      ].join('\n')
    )

    const result = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir },
      version: '19.4.3'
    })
    expect(result.servers).toEqual([])
    expect(result.nativeNames).toEqual(['forcedEnabled'])

    writeFileSync(
      join(agentDir, 'config.yml'),
      ['disabledProviders:', '  - native', 'mcp:', '  acpServers:', '    - forcedEnabled'].join(
        '\n'
      )
    )
    const providerOff = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir },
      version: '19.4.3'
    })
    expect(providerOff).toEqual({ servers: [], nativeNames: [] })
  })
})
