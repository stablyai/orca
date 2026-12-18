import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readOmpMcpServers } from './omp-mcp-servers'

const roots: string[] = []

afterEach(() => {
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
