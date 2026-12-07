import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StructuredMemoryFlushMcp } from './structured-memory-flush-mcp'

test('the fork tool endpoint persists only while its captured authority remains current', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-flush-mcp-'))
  const file = join(directory, 'saved')
  let current = true
  const endpoint = await StructuredMemoryFlushMcp.open({
    prompt: 'Preserve the source.',
    revalidate: async () => {
      if (!current) {
        throw new Error('Source revoked')
      }
    },
    tools: [
      {
        name: 'remember',
        description: 'Preserve one fact.',
        schema: { text: z.string() },
        invoke: async (value) => {
          const { text } = z.strictObject({ text: z.string() }).parse(value)
          await writeFile(file, text)
          return { saved: true }
        }
      }
    ]
  })
  const config = endpoint.configuration
  const client = new Client({ name: 'preservation-proof', version: '1' })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(config.url), {
        requestInit: { headers: config.http_headers }
      })
    )
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['remember'])
    await client.callTool({ name: 'remember', arguments: { text: 'retained' } })
    current = false
    await expect(
      client.callTool({ name: 'remember', arguments: { text: 'revoked' } })
    ).rejects.toThrow()
    expect(await readFile(file, 'utf8')).toBe('retained')
  } finally {
    await client.close()
    await endpoint.close()
    await rm(directory, { recursive: true, force: true })
  }
})
