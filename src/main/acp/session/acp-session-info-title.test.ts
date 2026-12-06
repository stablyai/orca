import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { AcpSessionTitleTracker } from '../timeline/acp-session-title'

const MAIN_SESSION = 'acp-main-session'
const CHILD_SESSION = 'acp-child-session'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAcpChat(
  options: {
    reopenWithTitle?: string
    initialNewTitle?: string | null
  } = {}
) {
  const spec = acpLaunchSpecFor('omp')!
  const agents: AcpScriptedAgent[] = []
  let loadCount = 0
  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    next.on('initialize', (request) =>
      next.reply(request, {
        protocolVersion: 1,
        agentInfo: { name: 'omp', title: 'omp', version: '19.4.3' },
        agentCapabilities: { loadSession: true }
      })
    )
    next.on('session/new', (request) => {
      next.reply(request, { sessionId: MAIN_SESSION })
      if (options.initialNewTitle !== undefined) {
        next.notify('session/update', {
          sessionId: MAIN_SESSION,
          update: {
            sessionUpdate: 'session_info_update',
            title: options.initialNewTitle
          }
        })
      }
    })
    next.on('session/load', (request) => {
      loadCount += 1
      if (options.reopenWithTitle !== undefined) {
        next.notify('session/update', {
          sessionId: MAIN_SESSION,
          update: {
            sessionUpdate: 'session_info_update',
            title: options.reopenWithTitle
          }
        })
      }
      next.reply(request, {})
    })
    next.on('session/prompt', (request) => {
      next.reply(request, { stopReason: 'end_turn' })
    })
    agents.push(next)
    return next
  }

  const observedTitles: { sessionId: string; name: string }[] = []
  const persistedTitles = new Map<string, string>()
  let host: StructuredAgentSessionHost | undefined
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const nativeId = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: nativeId
        ? {
            sessionId: nativeId,
            key: nativeId,
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    }
  }
  const makeAdapter = () =>
    new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: () => launch(),
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      stopGraceMs: 1,
      connect: (input, connectOptions) => new FakeAcpChild(input, connectOptions, makeAgent()),
      onTitleChanged: (sessionId, name) => observedTitles.push({ sessionId, name }),
      providerTitle: {
        read: (sessionId) => persistedTitles.get(sessionId),
        write: (sessionId, title) => {
          persistedTitles.set(sessionId, title)
        }
      },
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
  let adapter = makeAdapter()
  // A cold relaunch means a brand-new adapter: nothing but the persisted title survives.
  const adapterProxy = new Proxy(adapter, {
    get: (_target, property) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proxy forwards a property key of this very adapter instance, so the indexed access is sound.
      const value = adapter[property as keyof AcpStructuredSessionAdapter]
      return typeof value === 'function' ? value.bind(adapter) : value
    }
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter: adapterProxy }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'omp',
      agent: 'omp',
      providerHandle: undefined,
      accountHome: {
        variable: 'PI_CODING_AGENT_DIR',
        path: join(tmpdir(), 'agent-account')
      }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agents.forEach((scripted) => scripted.close())
  })

  const sendAndAccept = async (text: string) => {
    const send = rig.send(text)
    expect(await send.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
    })
  }

  await sendAndAccept('hello')

  const notifyTitle = (update: Record<string, unknown>, sessionId: string = MAIN_SESSION): void => {
    agents.at(-1)!.notify('session/update', {
      sessionId,
      update: { sessionUpdate: 'session_info_update', ...update }
    })
  }

  const relaunch = async () => {
    await adapter.closeAll()
    adapter = makeAdapter()
  }

  return {
    adapter: () => adapter,
    relaunch,
    observedTitles,
    notifyTitle,
    sendAndAccept,
    getLoadCount: () => loadCount
  }
}

describe('ACP session_info_update title sync', () => {
  it('propagates genuine main-session title changes, deduplicates repeats, and ignores blank, meta-only, and child-session updates', async () => {
    const { observedTitles, notifyTitle } = await openAcpChat({ initialNewTitle: null })

    notifyTitle({ title: '  Renamed\n\tSession  ' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([{ sessionId: HOST_TEST_SESSION, name: 'Renamed Session' }])
    })

    notifyTitle({ title: 'Renamed Session' })
    notifyTitle({ _meta: { 'opencode/compaction': { status: 'started' } } })
    notifyTitle({ title: 'Renamed Session' })
    notifyTitle({ title: '   ' })
    notifyTitle({ title: null })
    notifyTitle({ title: 'Renamed Session' })
    notifyTitle({ title: 'Subagent Title' }, CHILD_SESSION)

    notifyTitle({ title: 'Second Title' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([
        { sessionId: HOST_TEST_SESSION, name: 'Renamed Session' },
        { sessionId: HOST_TEST_SESSION, name: 'Second Title' }
      ])
    })

    notifyTitle({ title: 'Renamed Session' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([
        { sessionId: HOST_TEST_SESSION, name: 'Renamed Session' },
        { sessionId: HOST_TEST_SESSION, name: 'Second Title' },
        { sessionId: HOST_TEST_SESSION, name: 'Renamed Session' }
      ])
    })
  })

  it('treats title received during session/load reattach as baseline without overwriting, then propagates later renames', async () => {
    const { adapter, observedTitles, notifyTitle, sendAndAccept, getLoadCount } = await openAcpChat(
      {
        reopenWithTitle: 'Existing Title'
      }
    )

    await adapter().closeAll()
    await sendAndAccept('continue after reload')
    expect(getLoadCount()).toBe(1)

    notifyTitle({ title: 'Existing Title' })
    notifyTitle({ title: 'Fresh Rename' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([{ sessionId: HOST_TEST_SESSION, name: 'Fresh Rename' }])
    })
  })

  it('preserves the observed title baseline across a title-less session/load reattach', async () => {
    const { adapter, observedTitles, notifyTitle, sendAndAccept, getLoadCount } =
      await openAcpChat()

    notifyTitle({ title: 'Original Title' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([{ sessionId: HOST_TEST_SESSION, name: 'Original Title' }])
    })

    await adapter().closeAll()
    await sendAndAccept('continue after title-less reload')
    expect(getLoadCount()).toBe(1)

    notifyTitle({ title: 'Original Title' })
    notifyTitle({ title: 'Renamed After Reload' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([
        { sessionId: HOST_TEST_SESSION, name: 'Original Title' },
        { sessionId: HOST_TEST_SESSION, name: 'Renamed After Reload' }
      ])
    })
  })

  it('restores the persisted baseline on a fresh adapter: an unchanged snapshot is ignored and a genuine first rename propagates', async () => {
    const { relaunch, observedTitles, notifyTitle, sendAndAccept } = await openAcpChat()

    notifyTitle({ title: 'Original Title' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([{ sessionId: HOST_TEST_SESSION, name: 'Original Title' }])
    })

    await relaunch()
    await sendAndAccept('after cold relaunch')

    notifyTitle({ title: 'Original Title' })
    notifyTitle({ title: 'Renamed After Relaunch' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([
        { sessionId: HOST_TEST_SESSION, name: 'Original Title' },
        { sessionId: HOST_TEST_SESSION, name: 'Renamed After Relaunch' }
      ])
    })
  })

  it('propagates a rename that is the first title update after a cold relaunch', async () => {
    const { relaunch, observedTitles, notifyTitle, sendAndAccept } = await openAcpChat()

    notifyTitle({ title: 'Original Title' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([{ sessionId: HOST_TEST_SESSION, name: 'Original Title' }])
    })

    await relaunch()
    await sendAndAccept('after cold relaunch')

    notifyTitle({ title: 'Renamed First After Relaunch' })
    await vi.waitFor(() => {
      expect(observedTitles).toEqual([
        { sessionId: HOST_TEST_SESSION, name: 'Original Title' },
        { sessionId: HOST_TEST_SESSION, name: 'Renamed First After Relaunch' }
      ])
    })
  })

  it('keeps an active session title baseline even after the shared reattach cache evicts it', () => {
    const shared = new Map<string, string>()
    const tracker = new AcpSessionTitleTracker(shared)

    expect(
      tracker.observe(
        MAIN_SESSION,
        { sessionUpdate: 'session_info_update', title: 'Original Title' },
        { live: true }
      )
    ).toBe('Original Title')

    shared.clear()

    expect(
      tracker.observe(
        MAIN_SESSION,
        { sessionUpdate: 'session_info_update', title: 'Original Title' },
        { live: true }
      )
    ).toBeNull()
    expect(
      tracker.observe(
        MAIN_SESSION,
        { sessionUpdate: 'session_info_update', title: 'Updated Title' },
        { live: true }
      )
    ).toBe('Updated Title')
  })

  it('reports whether a provider session baseline is known locally or in the shared store', () => {
    const shared = new Map<string, string>()
    const tracker = new AcpSessionTitleTracker(shared)

    expect(tracker.knows(MAIN_SESSION)).toBe(false)
    shared.set(MAIN_SESSION, 'Original Title')
    expect(tracker.knows(MAIN_SESSION)).toBe(true)
  })
})
