import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { createAcpModelCatalogProbe } from '../discovery/acp-model-catalog-probe'
import { commandDiscoveryRig } from '../discovery/testing/acp-command-discovery.test-fixture'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { AcpLaunchGate, acpSpawnWindowKey } from './acp-launch-gate'
import type { AcpLaunchSpec } from './acp-launch-contract'

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const home = (path: string) => ({ variable: 'GEMINI_HOME', path })

describe('acpSpawnWindowKey', () => {
  it('normalizes trailing separators and Windows path casing', () => {
    expect(acpSpawnWindowKey(home('/home/alice/.gemini/'), 'linux')).toBe('/home/alice/.gemini')
    expect(acpSpawnWindowKey(home('/home/alice/.gemini'), 'linux')).toBe('/home/alice/.gemini')
    expect(acpSpawnWindowKey(home('C:\\Users\\Alice\\.gemini\\'), 'win32')).toBe(
      'c:\\users\\alice\\.gemini'
    )
    expect(acpSpawnWindowKey(home('c:/users/alice/.gemini'), 'win32')).toBe(
      'c:\\users\\alice\\.gemini'
    )
    expect(acpSpawnWindowKey(home('/home/alice/.gemini'), 'linux')).not.toBe(
      acpSpawnWindowKey(home('/home/alice/orca-home'), 'linux')
    )
  })
})

describe('AcpLaunchGate startup windows', () => {
  it('serializes same-account starts in FIFO order while keeping other accounts and agents concurrent', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const otherGate = new AcpLaunchGate('Other')
    const order: string[] = []

    const releaseFirst = await gate.enterSpawnWindow('/home/agy')
    order.push('first')
    const releaseOtherAccount = await gate.enterSpawnWindow('/home/agy-work')
    const releaseOtherAgent = await otherGate.enterSpawnWindow('/home/agy')

    const second = gate.enterSpawnWindow('/home/agy').then((release) => {
      order.push('second')
      return release
    })
    const third = gate.enterSpawnWindow('/home/agy').then((release) => {
      order.push('third')
      return release
    })

    await flush()
    expect(order).toEqual(['first'])

    releaseFirst()
    const releaseSecond = await second
    expect(order).toEqual(['first', 'second'])

    releaseSecond()
    const releaseThird = await third
    expect(order).toEqual(['first', 'second', 'third'])

    releaseThird()
    releaseOtherAccount()
    releaseOtherAgent()
  })

  it('ejects an aborted waiter without waking later waiters or deadlocking the queue', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const releaseFirst = await gate.enterSpawnWindow('/home/agy')

    const aborted = new AbortController()
    const second = gate.enterSpawnWindow('/home/agy', aborted.signal)
    let thirdGranted = false
    const third = gate.enterSpawnWindow('/home/agy').then((release) => {
      thirdGranted = true
      return release
    })

    aborted.abort(new Error('cancelled'))
    await expect(second).rejects.toThrow('cancelled')
    await flush()
    expect(thirdGranted).toBe(false)

    releaseFirst()
    const releaseThird = await third
    expect(thirdGranted).toBe(true)
    releaseThird()
  })

  it('keeps a held window closed on abort until cleanup releases it', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const held = new AbortController()
    const releaseFirst = await gate.enterSpawnWindow('/home/agy', held.signal)

    let secondGranted = false
    const second = gate.enterSpawnWindow('/home/agy').then((release) => {
      secondGranted = true
      return release
    })

    held.abort(new Error('timeout'))
    await flush()
    // The aborted child may still be closing; the next start must wait for cleanup release.
    expect(secondGranted).toBe(false)

    releaseFirst()
    const releaseSecond = await second
    expect(secondGranted).toBe(true)
    releaseSecond()
  })

  it('does not deadlock gate.run() when a waiter is queued behind a retained open', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const releaseFirst = await gate.enterSpawnWindow('/home/agy')
    const exited = new Set<() => void>()
    const connection = {
      onExit: (listener: () => void) => {
        exited.add(listener)
        return () => exited.delete(listener)
      },
      close: async () => {
        exited.forEach((listener) => listener())
        releaseFirst()
        return true
      }
    }
    gate.retain(connection)

    const waiterGate = gate.enter(undefined)
    const waiter = gate
      .enterSpawnWindow('/home/agy', waiterGate.signal)
      .finally(() => waiterGate.leave())

    let workRan = false
    await gate.run(
      async () => {},
      async () => {
        workRan = true
      }
    )

    await expect(waiter).rejects.toThrow()
    expect(workRan).toBe(true)
  })
})

function testSpec(gate: AcpLaunchGate, accountHomePath: string): AcpLaunchSpec {
  return {
    ...ANTIGRAVITY_LAUNCH_SPEC,
    privateTempDirectory: undefined,
    launchGate: gate,
    launchAccount: undefined,
    hostBackend: undefined,
    account: {
      pin: { accountHomeVariable: 'GEMINI_HOME' },
      resolve: async () => home(accountHomePath),
      environment: (_h, env) => env
    },
    modelDiscovery: {
      kind: 'session',
      listingNamesConfiguredModel: false,
      inPrivateFolder: true,
      listsOnDemand: true,
      discardSession: async () => {},
      listsCommandsInChatFolder: true
    }
  }
}

function chatAdapter(
  spec: AcpLaunchSpec,
  dataDirectory: string,
  accountPath: string,
  connect: NonNullable<AcpStructuredSessionAdapterDeps['connect']>
): AcpStructuredSessionAdapter {
  const launch = async () => ({
    spec,
    accountHome: home(accountPath),
    command: 'agy',
    prefixArgs: [],
    args: ['acp'],
    cwd: dataDirectory,
    env: { HOME: dataDirectory },
    envToDelete: [],
    fullAccess: false,
    resume: null
  })
  return new AcpStructuredSessionAdapter({
    spec,
    dataDirectory,
    resolveLaunch: launch,
    readLaunch: launch,
    connect,
    readProcessStartTime: async () => 1
  })
}

const acquireChat = (adapter: AcpStructuredSessionAdapter, sessionId: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a scripted acquire reads only these fields
  adapter.acquire({
    identity: { sessionId },
    fence: 1,
    spawnToken: `tok-${sessionId}`,
    events: { tryAppendTransition: () => ({ accepted: true }) }
  } as never)

describe('ACP startup window across real session, listing, and command paths', () => {
  it('holds the startup window from chat acquire through open session/new against a concurrent model listing', async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-acp-window-'))
    const accountPath = join(dataDirectory, '.gemini')
    dirs.push(dataDirectory)

    const gate = new AcpLaunchGate('Antigravity')
    const spec = testSpec(gate, accountPath)
    const events: string[] = []
    const sessionNewGate = Promise.withResolvers<void>()
    let chatChild: FakeAcpChild | undefined
    let listingSpawned = false

    const adapter = chatAdapter(spec, dataDirectory, accountPath, (spawn, options) => {
      events.push('chat:spawn')
      chatChild = new FakeAcpChild(spawn, options)
      chatChild.agent.on('initialize', (frame) => {
        events.push('chat:initialize')
        chatChild!.agent.reply(frame, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {}
        })
      })
      chatChild.agent.on('session/new', (frame) => {
        events.push('chat:session/new:start')
        void sessionNewGate.promise.then(() => {
          events.push('chat:session/new:done')
          chatChild!.agent.reply(frame, {
            sessionId: 'agy-chat-1',
            models: {
              currentModelId: 'gemini-3-pro',
              availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }]
            }
          })
        })
      })
      chatChild.agent.on('session/set_config_option', (frame) =>
        chatChild!.agent.reply(frame, {
          configOptions: [
            {
              id: 'mode',
              name: 'Mode',
              type: 'select',
              category: 'mode',
              currentValue: 'default',
              options: []
            }
          ]
        })
      )
      return chatChild
    })

    const probe = createAcpModelCatalogProbe(spec, {
      dataDirectory,
      homePath: dataDirectory,
      resolveEnvironment: async () => ({ HOME: dataDirectory }),
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ version: '1.5.16' }),
      connectSession: (spawn, options) => {
        listingSpawned = true
        events.push('listing:spawn')
        const child = new FakeAcpChild(spawn, options)
        child.agent.on('initialize', (frame) =>
          child.agent.reply(frame, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { delete: {} } }
          })
        )
        child.agent.on('session/new', (frame) => {
          events.push('listing:session/new')
          child.agent.reply(frame, {
            sessionId: 'agy-list-1',
            models: {
              currentModelId: 'gemini-3-pro',
              availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }]
            }
          })
        })
        child.agent.on('session/delete', (frame) => child.agent.reply(frame, {}))
        return child
      }
    })

    const acquired = await acquireChat(adapter, 'chat-1')

    // Start the model listing while chat-1 has spawned but has not finished open() yet.
    const listingPromise = probe(home(accountPath))
    await flush()
    expect(listingSpawned).toBe(false)

    // Start chat-1's open(); listing must still wait while initialize and session/new are in flight.
    const openPromise = adapter.open({
      sessionId: 'chat-1',
      fence: 1,
      acquisitionGeneration: acquired.acquisitionGeneration,
      signal: new AbortController().signal,
      permissionMode: () => null
    })
    await flush()
    expect(events).toEqual(['chat:spawn', 'chat:initialize', 'chat:session/new:start'])
    expect(listingSpawned).toBe(false)

    // Completing chat-1's session/new immediately frees the window for the listing while chat-1 stays live.
    sessionNewGate.resolve()
    await openPromise
    const catalog = await listingPromise
    expect(catalog.models.map((m) => m.id)).toEqual(['gemini-3-pro'])
    expect(events).toEqual([
      'chat:spawn',
      'chat:initialize',
      'chat:session/new:start',
      'chat:session/new:done',
      'listing:spawn',
      'listing:session/new'
    ])

    await adapter.closeAll()
  })

  it('keeps a second chat waiting until a failed first chat closes its connection', async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-acp-fail-'))
    const accountPath = join(dataDirectory, '.gemini')
    dirs.push(dataDirectory)

    const gate = new AcpLaunchGate('Antigravity')
    const spec = testSpec(gate, accountPath)
    const spawned: string[] = []
    let firstChild: FakeAcpChild | undefined
    let closeGate: PromiseWithResolvers<void> | undefined
    let failFirstClose = true

    const adapter = chatAdapter(spec, dataDirectory, accountPath, (spawn, options) => {
      const index = spawned.length + 1
      spawned.push(`chat-${index}`)
      const child = new FakeAcpChild(spawn, options)
      child.agent.on('initialize', (frame) =>
        child.agent.reply(frame, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {}
        })
      )
      if (index === 1) {
        firstChild = child
        child.agent.on('session/new', (frame) =>
          child.agent.fail(frame, -32000, 'Authentication required')
        )
        closeGate = Promise.withResolvers<void>()
        child.proveClose = async () => {
          await closeGate!.promise
          if (failFirstClose) {
            failFirstClose = false
            return false
          }
          child.exit()
          return true
        }
      } else {
        child.agent.on('session/new', (frame) =>
          child.agent.reply(frame, {
            sessionId: 'agy-chat-2',
            models: {
              currentModelId: 'gemini-3-pro',
              availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }]
            }
          })
        )
        child.agent.on('session/set_config_option', (frame) =>
          child.agent.reply(frame, {
            configOptions: [
              {
                id: 'mode',
                name: 'Mode',
                type: 'select',
                category: 'mode',
                currentValue: 'default',
                options: []
              }
            ]
          })
        )
      }
      return child
    })

    const first = await acquireChat(adapter, 'chat-1')

    const secondAcquire = acquireChat(adapter, 'chat-2')

    await expect(
      adapter.open({
        sessionId: 'chat-1',
        fence: 1,
        acquisitionGeneration: first.acquisitionGeneration,
        signal: new AbortController().signal,
        permissionMode: () => null
      })
    ).rejects.toThrow()

    // Retiring startup while the child is still closing must not release the window early.
    adapter.retireStartup('chat-1', first.acquisitionGeneration)
    const firstClose = adapter.closeSession('chat-1')
    await flush()
    expect(spawned).toEqual(['chat-1'])

    // Unproven close keeps the window held while the child is still alive.
    closeGate!.resolve()
    expect(await firstClose).toBe(false)
    await flush()
    expect(spawned).toEqual(['chat-1'])

    // Proven exit frees the window so chat-2 can spawn and open.
    firstChild!.exit()
    const second = await secondAcquire
    expect(spawned).toEqual(['chat-1', 'chat-2'])
    await adapter.open({
      sessionId: 'chat-2',
      fence: 1,
      acquisitionGeneration: second.acquisitionGeneration,
      signal: new AbortController().signal,
      permissionMode: () => null
    })

    await adapter.closeAll()
  })

  it('releases at-rest command discovery window as soon as session/new answers', async () => {
    const gate = new AcpLaunchGate('Antigravity')
    const accountPath = '/accounts/agy'
    const spec = testSpec(gate, accountPath)
    const sessionStarted = Promise.withResolvers<void>()

    const rig = await commandDiscoveryRig(
      (child) => {
        child.agent.on('initialize', (frame) =>
          child.agent.reply(frame, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: { sessionCapabilities: { delete: {} } }
          })
        )
        // Reply to session/new without sending available_commands_update yet.
        child.agent.on('session/new', (frame) => {
          child.agent.reply(frame, { sessionId: 'cmd-1' })
          sessionStarted.resolve()
        })
        child.agent.on('session/delete', (frame) => child.agent.reply(frame, {}))
      },
      {
        resolveEnvironment: async () => ({ PATH: '/bin', HOME: '/accounts' }),
        resolveCommand: () => '/usr/local/bin/agy',
        probeVersion: async () => ({ version: '1.5.16' })
      },
      spec
    )
    try {
      const record = agentSessionRecordFixture({
        sessionId: 'chat-cmd-1',
        provider: 'antigravity',
        accountHome: home(accountPath),
        location: { workspaceId: 'workspace-1', workspaceKind: 'folder' }
      })
      const scanPromise = rig.catalog.settled(record, 5_000, true)
      await sessionStarted.promise
      await flush()

      // Even while command discovery still waits for available_commands_update, the startup window is free.
      const release = await gate.enterSpawnWindow(acpSpawnWindowKey(home(accountPath)))
      release()

      await rig.dispose()
      await scanPromise.catch(() => undefined)
    } finally {
      await rig.dispose().catch(() => undefined)
    }
  })

  it('times out copyConversation when the same-account startup window stays held past 60s', async () => {
    vi.useFakeTimers()
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const controller = new AbortController()
      setTimeout(
        () =>
          controller.abort(
            new DOMException('The operation was aborted due to timeout', 'TimeoutError')
          ),
        ms
      )
      return controller.signal
    })
    try {
      const gate = new AcpLaunchGate('Antigravity')
      const accountPath = '/accounts/agy'
      const spec = testSpec(gate, accountPath)
      let spawned = false
      const adapter = chatAdapter(
        spec,
        '/tmp/orca-acp-copy-timeout',
        accountPath,
        (spawn, options) => {
          spawned = true
          return new FakeAcpChild(spawn, options)
        }
      )
      const releaseHeld = await gate.enterSpawnWindow(acpSpawnWindowKey(home(accountPath)))

      let settledError: unknown
      const copyPromise = adapter
        .copyConversation({
          identity: {
            sessionId: 'chat-copy-1',
            workspaceId: 'w1',
            hostId: 'local',
            agent: 'antigravity',
            providerHandle: null
          },
          providerSessionId: 'sess-orig',
          accountHome: home(accountPath)
        })
        .catch((error: unknown) => {
          settledError = error
        })

      await vi.advanceTimersByTimeAsync(60_000)

      expect(settledError).toBeInstanceOf(Error)
      const cause = settledError instanceof Error ? settledError.cause : undefined
      expect(cause).toBeInstanceOf(Error)
      expect(cause instanceof Error ? cause.name : undefined).toBe('TimeoutError')
      expect(spawned).toBe(false)

      releaseHeld()
      await copyPromise
      expect(spawned).toBe(false)
      const releaseNext = await gate.enterSpawnWindow(acpSpawnWindowKey(home(accountPath)))
      releaseNext()
      await adapter.closeAll()
    } finally {
      timeoutSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})
