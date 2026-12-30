// @orca-isolated-worker -- sets ORCA_SAFE_MODE; safe mode is cached per module instance.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useBotToolCredentialsRoot } from '../bots/tools/bot-tool-credentials'
import { botToolsPath } from '../bots/tools/bot-tools-path'
import { listMcpServers, setMcpServerSharedProcess } from './mcp-host-list'
import { addMcpServers } from './mcp-host-list-add'
import { mcpServersForLaunch } from './mcp-host-list-launch'
import { sharedMcpProcessIds } from './mcp-shared-process-servers'
import { syncPluginMcpServers } from './mcp-plugin-server-sync'

// Why before imports: safe mode is read once per process, as at app launch.
vi.hoisted(() => {
  process.env.ORCA_SAFE_MODE = '1'
})

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => useBotToolCredentialsRoot(tempDir('mcp-safe-mode-credentials-')))
afterEach(() => {
  useBotToolCredentialsRoot(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('in safe mode launches skip plugin servers and leave the saved list untouched', async () => {
  const folder = tempDir('mcp-safe-mode-')
  const [yours] = await addMcpServers(
    [{ name: 'mine', command: 'mine-mcp', args: [] }],
    { nameGiven: true },
    folder
  )
  const declared = [
    {
      pluginKey: 'acme.toolkit',
      pluginName: 'Acme Toolkit',
      server: { name: 'acme', command: 'npx', args: ['-y', 'acme@1'] }
    }
  ]
  await syncPluginMcpServers({ declared, held: new Set<string>() }, {}, folder)
  const plugin = (await listMcpServers(folder)).find((server) => server.plugin)
  await setMcpServerSharedProcess(plugin?.id ?? '', true, folder)
  const saved = readFileSync(botToolsPath(folder), 'utf8')

  const launch = await mcpServersForLaunch('claude', 'any', folder)
  expect(launch.servers.map((server) => server.name)).toEqual([yours.name])
  expect([...(await sharedMcpProcessIds(folder)).keys()]).toEqual([])
  expect(readFileSync(botToolsPath(folder), 'utf8')).toBe(saved)
  expect((await listMcpServers(folder)).some((server) => server.plugin)).toBe(true)
})
