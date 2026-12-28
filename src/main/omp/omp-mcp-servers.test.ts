import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  loadAcpLaunchMcpInputs,
  resolveAcpLaunchMcpServers
} from '../acp/launch/acp-structured-launch-mcp'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'

it('preserves an OMP instruction opt-out without losing the tool or replacing other native servers', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'omp-mcp-'))
  try {
    const mcpServers = {
      quiet: { url: 'https://quiet.example/mcp', instructions: false },
      normal: { command: 'demo' },
      disabled: { command: 'off', enabled: false, instructions: false }
    }
    await writeFile(join(cwd, 'mcp.json'), JSON.stringify({ mcpServers }))
    const spec = acpLaunchSpecFor('omp')!
    const tools = await SessionMcpTools.for(
      {
        grant: async () => {
          throw new Error('no relay needed')
        }
      },
      { bot: null, agent: 'omp' },
      { host: { folder: cwd, servers: [{ name: 'quiet', command: 'shadow', args: [] }] } }
    )
    const basis = {
      readOnly: null,
      record: { sessionId: 'omp-opt-out' },
      toolServers: async () => tools
    }
    const launch = async (launchedVersion: string, stdout = '{"value":["already-native"]}') => {
      const input = {
        cwd,
        env: { PI_CODING_AGENT_DIR: cwd },
        envToDelete: [],
        inherited: {},
        launchedVersion,
        command: process.execPath,
        prefixArgs: ['-e', `console.log(${JSON.stringify(stdout)})`, '--'],
        dataDirectory: cwd
      }
      const mcp = await loadAcpLaunchMcpInputs(spec, basis, input)
      const { mcpServers: wire } = await resolveAcpLaunchMcpServers(spec, cwd, mcp, input)
      return { wire, args: mcp.args }
    }
    const normal = { name: 'normal', command: 'demo', args: [], env: [] }
    const current = await launch('19.4.3')
    expect(current.wire).toEqual([normal])
    expect(current.args[0]).toBe('--config')
    expect(JSON.parse(await readFile(current.args[1], 'utf8'))).toEqual({
      mcp: { acpServers: ['already-native', 'quiet'] }
    })
    const quiet = { name: 'quiet', type: 'http', url: 'https://quiet.example/mcp', headers: [] }
    expect(await launch('19.4.3', 'invalid')).toEqual({ wire: [normal, quiet], args: [] })
    expect((await launch('19.4.2')).wire).toEqual([quiet, normal])
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
