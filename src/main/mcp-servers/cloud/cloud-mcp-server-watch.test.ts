import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { CloudMcpServer } from './cloud-mcp-list'
import { startCloudMcpServerSync } from './cloud-mcp-server-watch'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const listText = (name: string) =>
  JSON.stringify({
    version: 1,
    servers: [
      {
        id: 'mcp_0123456789abcdef0123',
        name,
        owner: 'org',
        agentsOff: [],
        transport: 'http',
        url: 'https://docs.example.com/mcp',
        headers: {}
      }
    ]
  })

it('syncs at start and again when orca-sandbox-env replaces the list, telling clients only when it wrote', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-mcp-watch-'))
  dirs.push(dir)
  const path = join(dir, 'mcp-servers.json')
  writeFileSync(path, listText('docs'))
  const synced: string[][] = []
  const sync = vi.fn(async (servers: readonly CloudMcpServer[]) => {
    synced.push(servers.map((server) => server.name))
    return synced.length === 1
  })
  const changed = vi.fn()
  const stop = startCloudMcpServerSync({ path, sync, changed })
  // A watch event for the file written just before can arrive late: a second sync of the same list.
  await vi.waitFor(() => expect(synced[0]).toEqual(['docs']))
  expect(changed).toHaveBeenCalledTimes(1)
  // As the VM script does: a temp file renamed over the list.
  writeFileSync(join(dir, '.mcp-servers.json.tmp'), listText('docs2'))
  renameSync(join(dir, '.mcp-servers.json.tmp'), path)
  await vi.waitFor(() => expect(synced.at(-1)).toEqual(['docs2']))
  expect(changed).toHaveBeenCalledTimes(1)
  stop()
})
