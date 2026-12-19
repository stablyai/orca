#!/usr/bin/env node
import { createEngineClient } from '../client'
import { assertAgentToken, readConnection } from './connection'
import { serveMcp } from './index'

async function main(): Promise<void> {
  const options = { ...(await readConnection(process.env)), version: '0.0.0' }
  await assertAgentToken(options)
  const client = createEngineClient(options)
  try {
    await client.connect()
    await serveMcp(client)
  } finally {
    client.close()
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
