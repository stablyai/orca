import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { getOpenCodePluginSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-module-source'

// fetch() takes HTTP_PROXY even for 127.0.0.1, which loses the status post and hands the proxy the hook token.
it('sends agent plugin posts straight to Orca when HTTP_PROXY is set', async () => {
  const received: string[] = []
  const listen = async (name: string): Promise<number> => {
    const server = createServer((request, response) => {
      received.push(`${name}: ${request.method} ${request.url}`)
      response.writeHead(204).end()
    })
    onTestFinished(() => void server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    return typeof address === 'object' && address ? address.port : 0
  }
  const orcaPort = await listen('Orca')
  const proxyPort = await listen('proxy')
  const dir = mkdtempSync(join(tmpdir(), 'orca-plugin-post-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const plugin = join(dir, 'plugin.mjs')
  const startSession = `
    const { event } = await OrcaOpenCodeStatusPlugin()
    await event({ event: { type: 'session.created', properties: { info: { id: 'session-1' } } } })
  `
  writeFileSync(plugin, `${getOpenCodePluginSource()}\n${startSession}`)

  await promisify(execFile)(process.execPath, [plugin], {
    env: {
      ...process.env,
      NO_PROXY: '',
      no_proxy: '',
      HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
      // Bun always follows HTTP_PROXY; Node does with this.
      NODE_USE_ENV_PROXY: '1',
      ORCA_PANE_KEY: 'tab:pane',
      ORCA_AGENT_HOOK_ENDPOINT: '',
      ORCA_AGENT_HOOK_PORT: String(orcaPort),
      ORCA_AGENT_HOOK_TOKEN: 'token'
    }
  })

  expect(received).toEqual(['Orca: POST /hook/opencode'])
})
