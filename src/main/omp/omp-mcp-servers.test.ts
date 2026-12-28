import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import {
  loadAcpLaunchMcpInputs,
  resolveAcpLaunchMcpServers
} from '../acp/launch/acp-structured-launch-mcp'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'

const normal = { name: 'normal', command: 'demo', args: [], env: [] }
const quiet = { name: 'quiet', type: 'http', url: 'https://quiet.example/mcp', headers: [] }

async function fixture(botOwnsQuiet = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'omp-mcp-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const mcpServers = {
    quiet: { url: 'https://quiet.example/mcp', instructions: false },
    normal: { command: 'demo' },
    disabled: { command: 'off', enabled: false, instructions: false }
  }
  await writeFile(join(cwd, 'mcp.json'), JSON.stringify({ mcpServers }))
  const spec = acpLaunchSpecFor('omp')!
  const tools = await SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'fixture' }) },
    { bot: botOwnsQuiet ? { botId: 'bot', folder: cwd } : null, agent: 'omp' },
    {
      own: botOwnsQuiet ? [{ name: 'quiet', command: 'bot-tool', args: [] }] : [],
      host: { folder: cwd, servers: [{ name: 'quiet', command: 'shadow', args: [] }] }
    }
  )
  const basis = {
    readOnly: null,
    record: { sessionId: 'omp-opt-out' },
    toolServers: async () => tools
  }
  const launch = async (launchedVersion: string, dataDirectory = cwd) => {
    const input = {
      cwd,
      env: { PI_CODING_AGENT_DIR: cwd },
      envToDelete: [],
      inherited: {},
      launchedVersion,
      dataDirectory
    }
    const mcp = await loadAcpLaunchMcpInputs(spec, basis, input)
    const { mcpServers: wire } = await resolveAcpLaunchMcpServers(spec, cwd, mcp, input)
    return { wire, args: mcp.args, release: mcp.release }
  }
  return { cwd, launch }
}

it('adds opted-out tools to the native list at session start, keeping intervening edits', async () => {
  const { cwd, launch } = await fixture()
  // Stand in for the two OMP settings APIs used by the actual launch extension.
  const dir = join(cwd, 'node_modules', '@oh-my-pi', 'pi-coding-agent')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ exports: { './config/*': './host.mjs' } })
  )
  const host = join(dir, 'host.mjs')
  await writeFile(
    host,
    `
    export const settings = { 'mcp.acpServers': ['removed', 'quiet'] }
    export const findScopedSettings = () => settings
    export const lookup = key => ({
      get: scope => scope[key],
      override: (scope, value) => { scope[key] = value }
    })
  `
  )
  const { settings } = await import(pathToFileURL(host).href)
  const { args, wire, release } = await launch('19.4.3')
  expect(wire).toEqual([normal])
  expect(args).toEqual(['--extension', expect.any(String)])
  const extension = await import(pathToFileURL(args[1]).href)
  const events = new Map()
  extension.default({ on: events.set.bind(events) })
  const start = events.get('session_start')
  settings['mcp.acpServers'] = ['added']
  await start({}, { cwd, agent: { kind: 'sub' } })
  expect(settings['mcp.acpServers']).toEqual(['added'])
  await start({}, { cwd, agent: { kind: 'main' } })
  expect(settings['mcp.acpServers']).toEqual(['added', 'quiet'])
  settings['mcp.acpServers'] = ['quiet', 'already-native']
  await start({}, { cwd, agent: { kind: 'main' } })
  expect(settings['mcp.acpServers']).toEqual(['quiet', 'already-native'])
  await release?.()
  await expect(access(args[1])).rejects.toMatchObject({ code: 'ENOENT' })
})

it('sends the OMP server instead of dropping it or substituting the host when setup fails', async () => {
  const { cwd, launch } = await fixture()
  // A file cannot contain the private launch folder.
  expect(await launch('19.4.3', join(cwd, 'mcp.json'))).toEqual({ wire: [normal, quiet], args: [] })
  expect(await launch('19.4.2')).toEqual({ wire: [quiet, normal], args: [] })
})

it('keeps a same-name bot tool as the only definition for that server', async () => {
  const { launch } = await fixture(true)
  expect(await launch('19.4.3')).toEqual({
    wire: [{ name: 'quiet', command: 'bot-tool', args: [], env: [] }, normal],
    args: []
  })
})
