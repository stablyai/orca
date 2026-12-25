import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ompAgentDir, readOmpMcpServers } from './omp-mcp-servers'

const roots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function setupFixture(configYaml: string): { cwd: string; agentDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'orca-omp-mcp-'))
  roots.push(root)
  const agentDir = join(root, 'home', '.omp', 'agent')
  const cwd = join(root, 'repo')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(join(cwd, '.omp'), { recursive: true })
  writeFileSync(join(agentDir, 'config.yml'), configYaml)
  writeFileSync(
    join(agentDir, 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        trusted: { type: 'http', url: 'http://127.0.0.1:4100/trusted' }
      }
    })
  )
  writeFileSync(
    join(cwd, '.omp', 'mcp.json'),
    JSON.stringify({
      mcpServers: {
        unlisted: {
          type: 'http',
          url: 'http://127.0.0.1:4100/mcp?k=${SECRET_VALUE}',
          headers: { Authorization: 'Bearer ${SECRET_VALUE}' }
        }
      }
    })
  )
  return { cwd, agentDir }
}

describe('readOmpMcpServers mcp.allowedServers', () => {
  it('excludes servers not listed in a non-empty mcp.allowedServers allowlist', async () => {
    const { cwd, agentDir } = setupFixture('mcp:\n  allowedServers:\n    - trusted\n')
    const servers = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir, SECRET_VALUE: 'test-secret' },
      version: '19.6.1'
    })
    expect(servers.map((s) => s.name)).toEqual(['trusted'])
  })

  it('keeps all configured servers when mcp.allowedServers is omitted or empty', async () => {
    const { cwd, agentDir } = setupFixture('mcp:\n  allowedServers: []\n')
    const servers = await readOmpMcpServers({
      cwd,
      env: { PI_CODING_AGENT_DIR: agentDir, SECRET_VALUE: 'test-secret' },
      version: '19.6.1'
    })
    expect(servers.map((s) => s.name).sort()).toEqual(['trusted', 'unlisted'])
  })
})

describe('readOmpMcpServers env names on win32', () => {
  it('expands PI_CODING_AGENT_DIR to the profile folder over a stale lowercase alias', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const root = mkdtempSync(join(tmpdir(), 'orca-omp-env-case-'))
    roots.push(root)
    const home = join(root, 'home')
    const profileAgentDir = join(home, '.custom-omp', 'profiles', 'work', 'agent')
    const cwd = join(root, 'repo')
    mkdirSync(profileAgentDir, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    writeFileSync(
      join(profileAgentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          profileServer: {
            type: 'http',
            url: 'http://127.0.0.1:4100/mcp',
            headers: { 'X-Agent-Dir': '${PI_CODING_AGENT_DIR}' }
          }
        }
      })
    )

    const servers = await readOmpMcpServers({
      cwd,
      env: {
        omp_profile: 'work',
        userprofile: home,
        pi_config_dir: '.custom-omp',
        pi_coding_agent_dir: join(root, 'stale-agent-dir')
      },
      version: '19.6.1'
    })

    expect(servers).toHaveLength(1)
    expect(servers[0]).toMatchObject({
      name: 'profileServer',
      headers: [{ name: 'X-Agent-Dir', value: profileAgentDir }]
    })
  })
})

describe('ompAgentDir profile override and path handling', () => {
  it('returns undefined when OMP_PROFILE or PI_PROFILE is invalid', () => {
    expect(
      ompAgentDir({
        HOME: '/tmp/home',
        OMP_PROFILE: '../bad',
        PI_CODING_AGENT_DIR: '/tmp/home/.omp/agent'
      })
    ).toBeUndefined()
    expect(
      ompAgentDir({
        HOME: '/tmp/home',
        PI_PROFILE: 'CON',
        PI_CODING_AGENT_DIR: '/tmp/home/.omp/agent'
      })
    ).toBeUndefined()
  })

  it('ignores inherited PI_CODING_AGENT_DIR from an overridden PI_PROFILE', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-omp-profile-override-'))
    roots.push(root)
    const home = join(root, 'home')
    const defaultAgentDir = join(home, '.omp', 'agent')
    const inheritedProfileDir = join(home, '.omp', 'profiles', 'work', 'agent')
    const cwd = join(root, 'repo')
    mkdirSync(defaultAgentDir, { recursive: true })
    mkdirSync(inheritedProfileDir, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    writeFileSync(
      join(defaultAgentDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          defaultServer: { type: 'http', url: 'http://127.0.0.1:4100/default' }
        }
      })
    )
    writeFileSync(
      join(inheritedProfileDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          workServer: { type: 'http', url: 'http://127.0.0.1:4100/work' }
        }
      })
    )

    const env = {
      HOME: home,
      USERPROFILE: home,
      OMP_PROFILE: 'default',
      PI_PROFILE: 'work',
      PI_CODING_AGENT_DIR: inheritedProfileDir
    }
    expect(ompAgentDir(env)).toBe(defaultAgentDir)
    const servers = await readOmpMcpServers({ cwd, env, version: '19.6.1' })
    expect(servers.map((server) => server.name)).toEqual(['defaultServer'])
  })

  it('keeps an explicit custom PI_CODING_AGENT_DIR when OMP_PROFILE overrides PI_PROFILE', () => {
    const home = join(tmpdir(), 'omp-home')
    const customDir = join(tmpdir(), 'custom-omp-agent')
    expect(
      ompAgentDir({
        HOME: home,
        USERPROFILE: home,
        OMP_PROFILE: 'default',
        PI_PROFILE: 'work',
        PI_CODING_AGENT_DIR: customDir
      })
    ).toBe(customDir)
  })

  it('expands a leading tilde in PI_CODING_AGENT_DIR against the launch home', () => {
    const home = join(tmpdir(), 'omp-tilde-home')
    expect(
      ompAgentDir({
        HOME: home,
        USERPROFILE: home,
        PI_CODING_AGENT_DIR: '~/custom-omp/agent'
      })
    ).toBe(join(home, 'custom-omp', 'agent'))
  })
})
