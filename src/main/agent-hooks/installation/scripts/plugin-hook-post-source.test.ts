import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import {
  getOpenCode2PluginSource,
  getOpenCodePluginSource
} from '../../../opencode/status-hooks/plugin-source/status-plugin-module-source'

async function listen(onRequest: (request: string, body: string) => void): Promise<number> {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      onRequest(`${request.method} ${request.url}`, body)
      response.writeHead(204).end()
    })
  })
  onTestFinished(() => void server.close())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

/** Returns once the plugin has nothing left to post, because its process ends by itself. */
async function runPlugin(source: string, orcaPort: number, env = {}): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-plugin-post-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const plugin = join(dir, 'plugin.mjs')
  writeFileSync(plugin, source)
  await promisify(execFile)(process.execPath, [plugin], {
    env: {
      ...process.env,
      ORCA_PANE_KEY: 'tab:pane',
      ORCA_OPENCODE_AGENT: '',
      ORCA_AGENT_HOOK_ENDPOINT: '',
      ORCA_AGENT_HOOK_PORT: String(orcaPort),
      ORCA_AGENT_HOOK_TOKEN: 'token',
      ...env
    }
  })
}

// fetch() takes HTTP_PROXY even for 127.0.0.1, which loses the status post and hands the proxy the hook token.
it('sends agent plugin posts straight to Orca when HTTP_PROXY is set', async () => {
  const received: string[] = []
  const orcaPort = await listen((request) => received.push(`Orca: ${request}`))
  const proxyPort = await listen((request) => received.push(`proxy: ${request}`))
  const startSession = `
    const { event } = await OrcaOpenCodeStatusPlugin()
    await event({ event: { type: 'session.created', properties: { info: { id: 'session-1' } } } })
  `

  await runPlugin(`${getOpenCodePluginSource()}\n${startSession}`, orcaPort, {
    NO_PROXY: '',
    no_proxy: '',
    HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
    // Bun always follows HTTP_PROXY; Node does with this.
    NODE_USE_ENV_PROXY: '1'
  })

  expect(received).toEqual(['Orca: POST /hook/opencode'])
})

// Orca reads a message part as Working, so one sent after the question hides that the agent waits.
it('posts no OpenCode 2 reply text while the session waits for the user', async () => {
  const received: unknown[] = []
  const orcaPort = await listen((_request, body) =>
    received.push(JSON.parse(body).payload.hook_event_name)
  )
  const replyEndsAfterQuestion = `
    const get = async ({ path }) => ({ data: { id: path.id } })
    const { event } = await OrcaOpenCodeStatusPlugin({ client: { session: { get } } })
    const sessionID = 'session-1'
    await event({ event: { type: 'permission.v2.asked', properties: { id: 'permission-1', sessionID } } })
    await event({
      event: {
        type: 'session.next.text.ended',
        properties: { sessionID, assistantMessageID: 'message-1', text: 'Running git status' }
      }
    })
  `

  await runPlugin(`${getOpenCode2PluginSource()}\n${replyEndsAfterQuestion}`, orcaPort)

  expect(received).toEqual(['PermissionRequest'])
})

// Shared-server mode routes SessionIdle by root sessionID; sending the child sessionID drops Idle and pins Working.
it('attributes unknown-lineage busy child idle to its stored root sessionID', async () => {
  const received: Array<{ event: string; sessionID: string }> = []
  const orcaPort = await listen((_request, body) => {
    const payload = JSON.parse(body).payload
    received.push({ event: payload.hook_event_name, sessionID: payload.sessionID })
  })
  const childIdleAfterCacheEvictionAndSdkOutage = `
    let sdkAvailable = true
    const get = async ({ path }) => {
      if (!sdkAvailable) throw new Error('sdk offline')
      if (path.id === 'child-1') return { data: { id: 'child-1', parentID: 'root-1' } }
      return { data: { id: path.id } }
    }
    const { event } = await OrcaOpenCodeStatusPlugin({ client: { session: { get } } })
    await event({
      event: { type: 'session.status', properties: { sessionID: 'child-1', status: { type: 'busy' } } }
    })
    for (let i = 0; i < 130; i += 1) {
      await event({
        event: {
          type: 'session.status',
          properties: { sessionID: 'other-' + i, status: { type: 'idle' } }
        }
      })
    }
    sdkAvailable = false
    await event({ event: { type: 'session.idle', properties: { sessionID: 'child-1' } } })
  `

  await runPlugin(
    `${getOpenCodePluginSource()}\n${childIdleAfterCacheEvictionAndSdkOutage}`,
    orcaPort
  )

  expect(received).toEqual([
    { event: 'SessionBusy', sessionID: 'root-1' },
    { event: 'SessionIdle', sessionID: 'root-1' }
  ])
})
