// A Pi start's bot tools handoff holds the bot's relay key, so no start that ends, fails or is
// withdrawn leaves it behind.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { BotToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import {
  piBotToolsHandoffPath,
  sweepPiBotToolsHandoffs,
  writePiBotToolsHandoff
} from '../../bots/tools/bot-tools-pi'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { piBotToolsLaunch } from './launch/pi-bot-tools-launch'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { PiRpcSessionAdapter, type PiRpcSessionAdapterDeps } from './rpc-session-adapter'

// A relayed Pi start goes through the daemon; none is reachable here, so each call answers that.
const relayedLaunches = vi.hoisted(() => ({ count: 0 }))
vi.mock('../../provider-relay/app-provider-relays', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  launchRelayedProviderProcess: async () => {
    relayedLaunches.count += 1
    return null
  }
}))

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pi-handoff-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const longAgo = new Date('2026-01-01T00:00:00Z')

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
  overrides: Partial<PiRpcSessionAdapterDeps> & {
    gate?: Promise<void>
    written?: () => void
    /** What the launch is, or how its composer fails, once its bot tools part is done. */
    after?: (launch: PiRpcResolvedLaunch) => PiRpcResolvedLaunch
  } = {}
) {
  const child = piScriptedChild()
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi requires a scripted launch and transport')
  }
  const { gate, written, after = (launch) => launch, ...deps } = overrides
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: async (input): Promise<PiRpcResolvedLaunch> => {
      await gate
      const launch = await resolvePiLaunch(input)
      const tools = await piBotToolsLaunch(root, await botTools())
      written?.()
      return after({ ...launch, ...tools })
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

  it('goes when the launch fails after its bot tools part', async () => {
    const { adapter } = adapterWith({
      after: () => {
        throw new Error('record no longer admitted')
      }
    })
    await expect(adapter.acquire(startInput())).rejects.toThrow()
    expect(handoffs()).toEqual([])
  })

  it('goes when Pi’s launch cannot be built from what resolved', async () => {
    const { adapter } = adapterWith({ after: (launch) => ({ ...launch, fullAccess: false }) })
    await expect(adapter.acquire(startInput())).rejects.toThrow()
    expect(handoffs()).toEqual([])
  })

  it('goes when an acquired start is let go before it opens, though its Pi has not exited', async () => {
    const { adapter } = adapterWith({
      openConnection: (launch, handlers) => {
        const connection = piScriptedChild().deps.openPiConnection!(launch, handlers)
        connection.close = async () => ({ root: 'live', tree: null })
        return connection
      }
    })
    await adapter.acquire(startInput())
    expect(handoffs()).toHaveLength(1)
    await adapter.releaseAcquisition({ sessionId: 'session-handoff' })
    expect(handoffs()).toEqual([])
  })

  it('stays for the current start when an earlier start’s open is refused', async () => {
    const { adapter } = adapterWith()
    await adapter.acquire(startInput())
    await expect(
      adapter.open({
        sessionId: 'session-handoff',
        fence: 1,
        acquisitionGeneration: 'an-earlier-start',
        signal: new AbortController().signal
      })
    ).rejects.toThrow()
    expect(handoffs()).toHaveLength(1)
  })

  it('starts no relayed Pi for a start withdrawn while its handoff is written', async () => {
    const writing = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const { adapter } = adapterWith({
      // Without an injected transport the start goes through the relayed launch.
      openConnection: undefined,
      after: (launch) => ({
        ...launch,
        writeHandoff: async () => {
          writing.resolve()
          await gate.promise
          await launch.writeHandoff?.()
        }
      })
    })
    relayedLaunches.count = 0
    const abort = new AbortController()
    const acquired = adapter.acquire(startInput(abort.signal))
    await writing.promise
    abort.abort()
    gate.resolve()
    await expect(acquired).rejects.toThrow()
    expect(relayedLaunches.count).toBe(0)
    expect(handoffs()).toEqual([])
  })

  it('leaves a file already at its path, which it did not write', async () => {
    let path = ''
    const { adapter } = adapterWith({
      after: (launch) => {
        path = launch.botTools!.handoff
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(path, 'not this start’s')
        return launch
      }
    })
    await expect(adapter.acquire(startInput())).rejects.toThrow()
    expect(readFileSync(path, 'utf8')).toBe('not this start’s')
  })

  it('goes when its bot’s grants end, and an earlier run’s leftover goes at app start', async () => {
    const scout = await piBotToolsLaunch(root, await botTools('scout'))
    const other = await piBotToolsLaunch(root, await botTools('other'))
    await Promise.all([scout.writeHandoff?.(), other.writeHandoff?.()])
    const relay = new BotToolRelay((url, init) => fetch(url, init))
    await relay.revoke('scout')
    relay.close()
    expect(handoffs()).toEqual([basename(other.botTools!.handoff)])
    const leftover = join(root, 'pi-bot-tools', '0b5c2a64-3f0e-4c8e-9d1a-7e2f4b6c8a90.json')
    const notOurs = join(root, 'pi-bot-tools', 'notes.txt')
    // A name the writer never makes: random UUIDs are version 4.
    const notMade = join(root, 'pi-bot-tools', '00000000-0000-0000-0000-000000000000.json')
    for (const path of [leftover, notOurs, notMade]) {
      writeFileSync(path, '{}')
      utimesSync(path, longAgo, longAgo)
    }
    await sweepPiBotToolsHandoffs(root)
    // A start of this run still holds its own, and a file no start wrote stays.
    expect(handoffs().sort()).toEqual(
      [basename(other.botTools!.handoff), 'notes.txt', basename(notMade)].sort()
    )
    await other.release?.()
  })
})

describe.skipIf(process.platform === 'win32')('the handoff folder', () => {
  it('is made owner-only even when it already exists with wider access', async () => {
    const folder = join(root, 'pi-bot-tools')
    mkdirSync(folder)
    chmodSync(folder, 0o755)
    await writePiBotToolsHandoff(piBotToolsHandoffPath(root), '{}', 'scout')
    expect(statSync(folder).mode & 0o777).toBe(0o700)
  })

  it('is refused when it is not a folder of this user’s own', async () => {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(root, 'pi-bot-tools'))
    await expect(
      writePiBotToolsHandoff(piBotToolsHandoffPath(root), '{}', 'scout')
    ).rejects.toThrow()
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('is left alone by the app-start sweep when it links elsewhere', async () => {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    const kept = ['keep.txt', '0b5c2a64-3f0e-4c8e-9d1a-7e2f4b6c8a90.json']
    for (const name of kept) {
      writeFileSync(join(elsewhere, name), 'kept')
      utimesSync(join(elsewhere, name), longAgo, longAgo)
    }
    symlinkSync(elsewhere, join(root, 'pi-bot-tools'))
    await sweepPiBotToolsHandoffs(root)
    expect(readdirSync(elsewhere).sort()).toEqual([...kept].sort())
    // Windows has no owner or mode check, but a link (or junction) is still not Orca's folder.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      await sweepPiBotToolsHandoffs(root)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
    expect(readdirSync(elsewhere).sort()).toEqual([...kept].sort())
  })
})
