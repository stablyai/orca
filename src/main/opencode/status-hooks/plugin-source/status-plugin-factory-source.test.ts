import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { getOpenCode2PluginSource } from './status-plugin-module-source'

interface HookPostBody {
  payload: {
    hook_event_name: string
    role?: string
    text?: string
    messageID?: string
    sessionID?: string
  }
}

interface PluginHooks {
  event: (input: { event: Record<string, unknown> }) => Promise<void>
  dispose: () => Promise<void>
}

interface GeneratedPluginModule {
  OrcaOpenCodeStatusPlugin: (ctx?: {
    client?: {
      session: {
        get: (input: { path: { id: string } }) => Promise<{ data: { id: string } }>
      }
    }
  }) => Promise<PluginHooks>
}

const ENV_KEYS = [
  'ORCA_PANE_KEY',
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_AGENT_HOOK_ENDPOINT',
  'ORCA_OPENCODE_AGENT'
] as const

const tempDirs: string[] = []
const servers: Server[] = []
const savedEnv = new Map<string, string | undefined>()

function saveAndSetEnv(overrides: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

async function startHookServer(): Promise<{
  port: number
  received: HookPostBody[]
}> {
  const received: HookPostBody[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer | string) => {
      body += chunk.toString()
    })
    req.on('end', () => {
      received.push(JSON.parse(body) as HookPostBody)
      res.writeHead(200)
      res.end('ok')
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address() as AddressInfo
  return { port: address.port, received }
}

async function loadFreshOpenCode2Plugin(
  port: number,
  client: {
    session: {
      get: (input: { path: { id: string } }) => Promise<{ data: { id: string } }>
    }
  }
): Promise<PluginHooks> {
  saveAndSetEnv({
    ORCA_PANE_KEY: 'pane-opencode2-test',
    ORCA_AGENT_HOOK_PORT: String(port),
    ORCA_AGENT_HOOK_TOKEN: 'token-opencode2-test',
    ORCA_AGENT_HOOK_ENDPOINT: undefined,
    ORCA_OPENCODE_AGENT: 'opencode2'
  })
  const dir = mkdtempSync(join(tmpdir(), 'orca-opencode2-plugin-'))
  tempDirs.push(dir)
  const filePath = join(dir, 'plugin.mjs')
  writeFileSync(filePath, getOpenCode2PluginSource(), 'utf8')
  const mod = (await import(pathToFileURL(filePath).href)) as GeneratedPluginModule
  return mod.OrcaOpenCodeStatusPlugin({ client })
}

async function settleAsyncWork(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 60))
}

afterEach(async () => {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  savedEnv.clear()
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('status-plugin-factory-source session.next.text.ended', () => {
  it('does not post MessagePart while the session is waiting for input', async () => {
    const { port, received } = await startHookServer()
    const hooks = await loadFreshOpenCode2Plugin(port, {
      session: { get: async ({ path }) => ({ data: { id: path.id } }) }
    })

    await hooks.event({
      event: {
        type: 'permission.v2.asked',
        properties: {
          id: 'perm-1',
          sessionID: 'sess-root',
          permission: 'bash',
          patterns: ['git status']
        }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.started',
        properties: { sessionID: 'sess-root', assistantMessageID: 'msg-1' }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.delta',
        properties: { assistantMessageID: 'msg-1', delta: 'Running git status' }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.ended',
        properties: {
          sessionID: 'sess-root',
          assistantMessageID: 'msg-1',
          text: 'Running git status'
        }
      }
    })

    await settleAsyncWork()
    expect(received.map((entry) => entry.payload.hook_event_name)).toEqual(['PermissionRequest'])
    await hooks.dispose()
  })

  it('drops session.next.text.ended if permission arrives during lineage lookup', async () => {
    const { port, received } = await startHookServer()
    let resolveLookup: (() => void) | null = null
    const lookupPromise = new Promise<{ data: { id: string } }>((resolve) => {
      resolveLookup = () => resolve({ data: { id: 'sess-race' } })
    })
    const hooks = await loadFreshOpenCode2Plugin(port, {
      session: { get: () => lookupPromise }
    })

    const textEndedPromise = hooks.event({
      event: {
        type: 'session.next.text.ended',
        properties: {
          sessionID: 'sess-race',
          assistantMessageID: 'msg-race',
          text: 'Checking deployment...'
        }
      }
    })
    const permissionPromise = hooks.event({
      event: {
        type: 'permission.asked',
        properties: {
          id: 'perm-race',
          sessionID: 'sess-race',
          permission: 'bash',
          patterns: ['deploy.sh']
        }
      }
    })

    resolveLookup?.()
    await Promise.all([textEndedPromise, permissionPromise])
    await settleAsyncWork()

    expect(received.map((entry) => entry.payload.hook_event_name)).toEqual(['PermissionRequest'])
    await hooks.dispose()
  })

  it('drops session.next.text.ended if disposed during lineage lookup', async () => {
    const { port, received } = await startHookServer()
    let resolveLookup: (() => void) | null = null
    const lookupPromise = new Promise<{ data: { id: string } }>((resolve) => {
      resolveLookup = () => resolve({ data: { id: 'sess-dispose' } })
    })
    const hooks = await loadFreshOpenCode2Plugin(port, {
      session: { get: () => lookupPromise }
    })

    const textEndedPromise = hooks.event({
      event: {
        type: 'session.next.text.ended',
        properties: {
          sessionID: 'sess-dispose',
          assistantMessageID: 'msg-dispose',
          text: 'Late reply'
        }
      }
    })

    await hooks.dispose()
    resolveLookup?.()
    await textEndedPromise
    await settleAsyncWork()

    expect(received.some((entry) => entry.payload.hook_event_name === 'MessagePart')).toBe(false)
  })

  it('still posts buffered delta text as MessagePart during an active working turn', async () => {
    const { port, received } = await startHookServer()
    const hooks = await loadFreshOpenCode2Plugin(port, {
      session: { get: async ({ path }) => ({ data: { id: path.id } }) }
    })

    await hooks.event({
      event: {
        type: 'session.status',
        properties: { sessionID: 'sess-work', status: { type: 'busy' } }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.started',
        properties: { sessionID: 'sess-work', assistantMessageID: 'msg-work' }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.delta',
        properties: { assistantMessageID: 'msg-work', delta: 'Hello ' }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.delta',
        properties: { assistantMessageID: 'msg-work', delta: 'world' }
      }
    })
    await hooks.event({
      event: {
        type: 'session.next.text.ended',
        properties: { sessionID: 'sess-work', assistantMessageID: 'msg-work' }
      }
    })

    await settleAsyncWork()
    const messagePart = received.find((entry) => entry.payload.hook_event_name === 'MessagePart')
    expect(messagePart?.payload).toEqual({
      hook_event_name: 'MessagePart',
      role: 'assistant',
      text: 'Hello world',
      messageID: 'msg-work',
      sessionID: 'sess-work'
    })
    await hooks.dispose()
  })
})
