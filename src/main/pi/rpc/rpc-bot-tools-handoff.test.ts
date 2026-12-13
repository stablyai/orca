// A Pi start's bot tools handoff holds the bot's relay key, so no start that ends, fails or is
// withdrawn leaves it behind.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { BotToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import { sweepPiBotToolsHandoffs, writePiBotToolsHandoff } from '../../bots/bot-tools-pi'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { piBotToolsLaunch } from './launch/pi-bot-tools-launch'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { PiRpcSessionAdapter, type PiRpcSessionAdapterDeps } from './rpc-session-adapter'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-handoff-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const handoffs = (): string[] => {
  const folder = join(root, 'pi-bot-tools')
  return existsSync(folder) ? readdirSync(folder) : []
}

async function botTools(botId = 'scout'): Promise<SessionMcpTools> {
  return SessionMcpTools.for(
    {
      grant: async () => ({
        origin: 'http://127.0.0.1:1',
        token: 'relay-key-for-test',
        identity: 'identity-key-for-test'
      })
    },
    { bot: { botId, folder: join(root, 'home') }, agent: 'pi' },
    { own: [{ name: 'calendar', url: 'https://calendar.example/mcp', credential: 'cred-1' }] }
  )
}

function startInput(signal?: AbortSignal): StructuredAgentSessionAcquireInput {
  return {
    identity: {
      sessionId: 'session-handoff',
      workspaceId: 'workspace-test',
      hostId: 'local',
      agent: 'pi',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 'spawn-test',
    ...(signal ? { signal } : {}),
    events: {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      tryAppendTransition: () => ({ accepted: true })
    }
  }
}

/** A Pi adapter whose launches carry a bot's tools through a real handoff. */
function adapterWith(
  overrides: Partial<PiRpcSessionAdapterDeps> & { gate?: Promise<void>; written?: () => void } = {}
) {
  const child = piScriptedChild()
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi requires a scripted launch and transport')
  }
  const { gate, written, ...deps } = overrides
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: async (input): Promise<PiRpcResolvedLaunch> => {
      await gate
      const launch = await resolvePiLaunch(input)
      const tools = await piBotToolsLaunch(root, await botTools())
      written?.()
      return { ...launch, ...tools }
    },
    openConnection: openPiConnection,
    readProcessStartTime,
    logger: recordingStructuredAgentSessionLogger().logger,
    onLifecycle: () => {},
    onSettled: () => {},
    ...deps
  })
  return { adapter, child }
}

describe('a Pi start’s bot tools handoff', () => {
  it('goes when the start is withdrawn while its launch resolves', async () => {
    const gate = Promise.withResolvers<void>()
    const written = Promise.withResolvers<void>()
    const { adapter } = adapterWith({ gate: gate.promise, written: written.resolve })
    const abort = new AbortController()
    const acquired = adapter.acquire(startInput(abort.signal))
    abort.abort()
    await expect(acquired).rejects.toThrow()
    gate.resolve()
    // The launch writes its handoff after the withdrawal; it must still go.
    await written.promise
    await vi.waitFor(() => expect(handoffs()).toEqual([]))
  })

  it('goes when Pi cannot be spawned', async () => {
    const { adapter } = adapterWith({
      openConnection: () => {
        throw new Error('spawn failed')
      }
    })
    await expect(adapter.acquire(startInput())).rejects.toThrow()
    expect(handoffs()).toEqual([])
  })

  it('goes once the start has opened, even when Pi never loaded the extension', async () => {
    const { adapter, child } = adapterWith()
    const acquired = await adapter.acquire(startInput())
    expect(handoffs()).toHaveLength(1)
    child.releaseHandshake()
    await adapter.open({
      sessionId: 'session-handoff',
      fence: 1,
      acquisitionGeneration: acquired.acquisitionGeneration,
      signal: new AbortController().signal
    })
    expect(handoffs()).toEqual([])
  })

  it('goes when its bot’s grants end, and an earlier run’s leftover goes at app start', async () => {
    await piBotToolsLaunch(root, await botTools('scout'))
    const other = await piBotToolsLaunch(root, await botTools('other'))
    const relay = new BotToolRelay((url, init) => fetch(url, init))
    await relay.revoke('scout')
    relay.close()
    expect(handoffs()).toEqual([basename(other.botTools!.handoff)])
    const leftover = join(root, 'pi-bot-tools', 'earlier-run.json')
    writeFileSync(leftover, '{}')
    utimesSync(leftover, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'))
    await sweepPiBotToolsHandoffs(root)
    // A start of this run still holds its own.
    expect(handoffs()).toEqual([basename(other.botTools!.handoff)])
    await other.release?.()
  })
})

describe.skipIf(process.platform === 'win32')('the handoff folder', () => {
  it('is made owner-only even when it already exists with wider access', async () => {
    const folder = join(root, 'pi-bot-tools')
    mkdirSync(folder)
    chmodSync(folder, 0o755)
    await writePiBotToolsHandoff(root, '{}', 'scout')
    expect(statSync(folder).mode & 0o777).toBe(0o700)
  })

  it('is refused when it is not a folder of this user’s own', async () => {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(root, 'pi-bot-tools'))
    await expect(writePiBotToolsHandoff(root, '{}', 'scout')).rejects.toThrow()
    expect(readdirSync(elsewhere)).toEqual([])
  })
})
