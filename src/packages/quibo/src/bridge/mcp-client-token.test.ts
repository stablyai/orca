import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startFactoryMcpServer } from '../factory-mcp/http-server'
import { createReadTools } from '../factory-mcp/read-tools'
import { parseHubConfig } from '../hub/schema'
import { connectMessagesClient } from './mcp-client'

const TOKEN = 'quibo-test-token-0123456789-abcdefghijklmnopqrstuvwxyz'
let root: string

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'quibo-token-'))
  await writeFile(path.join(root, 'secrets.env'), `MCP_TOKEN=${TOKEN}\n`)
})

afterAll(() => rm(root, { recursive: true, force: true }))

function endpoint(url: string, token?: unknown) {
  const { mcp } = parseHubConfig(root, { mcp: { transport: 'http', url, token } })
  if (!mcp) {
    throw new Error('no mcp endpoint')
  }
  return mcp
}

it('refuses a token written into the hub file, without quoting it', () => {
  let message = ''
  try {
    endpoint('http://127.0.0.1:1/mcp', TOKEN)
  } catch (error) {
    message = inspect(error)
  }
  expect(message).toContain('mcp.token')
  expect(message).not.toContain(TOKEN)
})

it('authenticates to the factory server with the referenced token', async () => {
  const server = await startFactoryMcpServer({
    tools: createReadTools({ projects: [], owners: [] }),
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    audit: () => {}
  })
  const url = `http://127.0.0.1:${server.port}/mcp`
  try {
    await expect(connectMessagesClient(endpoint(url))).rejects.toThrow()
    const ref = { envFile: 'secrets.env', key: 'MCP_TOKEN' }
    const client = await connectMessagesClient(endpoint(url, ref))
    await client.close()
  } finally {
    await server.close()
  }
})

it('keeps the token out of errors and does not follow redirects with it', async () => {
  const paths: string[] = []
  const hostile = createServer((request, response) => {
    paths.push(request.url ?? '')
    if (request.url === '/moved') {
      response.writeHead(307, { location: '/mcp' }).end()
    } else {
      response.writeHead(401).end(`rejected ${request.headers.authorization}`)
    }
  })
  await new Promise<void>((resolve) => hostile.listen(0, '127.0.0.1', resolve))
  const address = hostile.address()
  if (!address || typeof address === 'string') {
    throw new Error('mock server has no port')
  }
  const base = `http://127.0.0.1:${address.port}`
  const ref = { envFile: 'secrets.env', key: 'MCP_TOKEN' }
  try {
    const failure = await connectMessagesClient(endpoint(`${base}/mcp`, ref)).catch((e) => e)
    expect(inspect(failure)).toContain('rejected Bearer [redacted]')
    expect(inspect(failure)).not.toContain(TOKEN)
    await expect(connectMessagesClient(endpoint(`${base}/moved`, ref))).rejects.toThrow()
    expect(paths).toEqual(['/mcp', '/moved'])
  } finally {
    hostile.closeAllConnections()
    hostile.close()
  }
})
