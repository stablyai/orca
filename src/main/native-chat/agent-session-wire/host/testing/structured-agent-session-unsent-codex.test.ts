import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { advanceCodexAuthEpochForHome } from '../../../../codex/structured/launch/codex-auth-epoch'
import { AgentSessionAcquisitionExitProvenError } from '../../acquisition/structured-agent-session-acquisition-errors'
import { CodexAppServerRequestError } from '../../../../codex/app-server/codex-app-server-request-error'
import { sendReplayAccount } from '../../startup/structured-agent-session-send-account'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DaemonClient } from '../../../../daemon/transport/client/daemon-client'
import { DaemonRequestTimeoutError } from '../../../../daemon/protocol/daemon-errors'
import { enumerateDirectoryOnce } from '../../../../daemon/permissions/directory-enumeration-probe'
import { ProviderRelayHost } from '../../../../daemon/provider-relay/provider-relay-host'
import type { ProviderRelaySpawnSpec } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import {
  installProviderRelayRoute,
  launchRelayedProviderProcess
} from '../../../../provider-relay/app-provider-relays'
import {
  pinProviderRelayFront,
  takeProviderRelayFrontPin,
  takeProviderRelayFrontRefused
} from '../../../../provider-relay/provider-relay-front-pins'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { acquireCodexStructuredSession } from '../../../../codex/structured/acquisition/codex-structured-session-acquire'
import {
  CodexAcquisitionRegistry,
  type CodexSession
} from '../../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { createCodexStructuredNotificationRetry } from '../../../../codex/structured/session-lifecycle/codex-structured-notification-retry'
import { codexAcquireFailure } from '../../../../codex/app-server/codex-startup-outcome'
import { AgentModelCatalogStore } from '../../../agent-model-catalog/agent-model-catalog-store'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_NOW } from './structured-agent-session-host-test-data.test-fixture'

const fx = vi.hoisted(() => ({ home: '' }))
let chat = ''
let rig: QueuedMessageTestRig | undefined
let daemon: ProviderRelayHost | undefined

vi.mock(import('node:os'), async (load) => ({
  ...(await load()),
  homedir: () => fx.home
}))
afterEach(async () => {
  await rig?.dispose()
  await daemon?.dispose()
  await rm(fx.home, { recursive: true, force: true })
  installProviderRelayRoute(null)
  takeProviderRelayFrontPin(chat)
  takeProviderRelayFrontRefused(chat)
})

const modes =
  'refused no-socket disconnected bare ambiguous retry-same retry-switch next-flight next-refusal retry-reauth'
it.each(modes.split(' '))('replays only a proven unsent start: %s', async (mode) => {
  const SESSION = (chat = `unsent-${mode}`)
  daemon = new ProviderRelayHost({
    runtimeDir: join(tmpdir(), 'unused-unsent-codex'),
    appVersion: null,
    entryPath: null,
    daemonInstance: 'same-start',
    acceptsWork: () => false,
    onLiveCountChanged: () => {},
    log: () => {}
  })
  const disconnected = new DaemonClient({
    socketPath: join(tmpdir(), 'unused-codex-socket'),
    tokenPath: join(tmpdir(), 'unused-codex-token')
  })
  let connected = true
  let spawnRequests = 0
  let attempts = 0
  let opened = 0
  fx.home = await mkdtemp(join(tmpdir(), 'unsent-auth-'))
  let selected = join(fx.home, 'a')
  await mkdir(selected)
  await writeFile(join(selected, 'auth.json'), 'synthetic-a')
  const fakeClient = {
    ensureConnectedWithin: async () => {
      if (!connected) {
        throw new Error('disconnected')
      }
    },
    getDaemonIdentity: () =>
      connected ? { providerRelay: true, pid: 1, launchNonce: 'same-start' } : null,
    getLastHelloDaemonIdentity: () => ({ launchNonce: 'same-start' }),
    getLastAuthenticatedConnectionGeneration: () => 1,
    isConnected: () => connected,
    getAuthenticatedConnectionGeneration: () => (connected ? 1 : null),
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: async (
      type: string,
      payload: { spec: ProviderRelaySpawnSpec; chatKey: string; cwd: string }
    ) => {
      if (type === 'probeProviderCwd') {
        return { outcome: await enumerateDirectoryOnce(payload.cwd) }
      }
      if (type === 'relayList') {
        return { relays: [], daemonInstance: 'same-start' }
      }
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type !== 'relaySpawn') {
        return {}
      }
      spawnRequests++
      if (mode === 'ambiguous') {
        throw new DaemonRequestTimeoutError('reply suppressed')
      }
      if (mode === 'no-socket') {
        return disconnected.request(type, payload)
      }
      if (mode === 'bare') {
        return { refused: 'unavailable' }
      }
      return daemon!.spawn(payload.spec, payload.chatKey)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the synthetic relay route implements every client method exercised by acquisition and settlement
  const client = fakeClient as unknown as DaemonClient
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const sessions = new Map<string, CodexSession>()
  const acquisitions = new CodexAcquisitionRegistry()
  const retries = createCodexStructuredNotificationRetry({
    sessionFor: (id) => sessions.get(id),
    translate: () => ({ accepted: true })
  })
  let exercise = false
  rig = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        if (!exercise) {
          return adapter.acquire(input)
        }
        attempts++
        return acquireCodexStructuredSession({
          input,
          sessions,
          acquisitions,
          notificationRetries: retries,
          deps: {
            modelCatalog: new AgentModelCatalogStore(),
            resolveLaunch: async () => {
              if (attempts === 3 && mode === 'retry-reauth') {
                advanceCodexAuthEpochForHome(selected)
              }
              if (attempts === 3 && mode === 'retry-switch') {
                selected = join(fx.home, 'b')
              }
              return {
                command: 'never-executed',
                args: [],
                cwd: tmpdir(),
                codexHome: selected,
                resumeThreadId: null
              }
            },
            openConnection: async (launch, handlers) => {
              opened++
              if (attempts === 1 || (attempts === 3 && mode === 'next-refusal')) {
                pinProviderRelayFront(
                  { chatKey: SESSION, spawnToken: input.spawnToken },
                  'same-start'
                )
                await launchRelayedProviderProcess(
                  { ...launch, env: { [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: input.spawnToken } },
                  {
                    chatKey: SESSION,
                    markers: { agent: 'codex', markers: [] },
                    beforeSpawn: async (spec: ProviderRelaySpawnSpec) => {
                      if (mode === 'disconnected') {
                        connected = false
                      }
                      return spec
                    }
                  }
                )
                throw new Error('expected refused relay')
              }
              if (attempts === 2 && ['retry-same', 'retry-switch', 'retry-reauth'].includes(mode)) {
                throw new AgentSessionAcquisitionExitProvenError(
                  new CodexAppServerRequestError(
                    'thread/start',
                    -32001,
                    'Server overloaded; retry later.'
                  )
                )
              }
              if (attempts === 2 && mode.startsWith('next-')) {
                rig!.host.collaboratorsForTests().runtimeState.startFlights.get(SESSION)!.abort()
                input.signal?.throwIfAborted()
              }
              takeProviderRelayFrontRefused(SESSION)
              await handlers?.onSpawned?.(4242)
              return {
                pid: 4242,
                closed: false,
                request: async () => ({}),
                notify: () => {},
                respond: () => true,
                respondWithError: () => {},
                close: async () => true
              }
            },
            readProcessStartTime: async () => 1_700_000_000_000
          },
          deliver: (_window, _session, event) => event(),
          handleServerRequest: () => {},
          handleUnhandledFrame: () => {},
          forceCloseUnexpected: async () => true
        })
          .then(async (acquired) => ({ ...acquired, link: (await adapter.acquire(input)).link }))
          .catch((error: unknown) => {
            throw codexAcquireFailure(error)
          })
      }
    })
  })
  const state = rig.host.collaboratorsForTests()
  await eventually(() => expect(state.sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const original = state.sessions.get(SESSION)!.child!
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'synthetic original exit',
    fence: original.fence,
    acquisitionGeneration: original.generation!,
    observedAt: HOST_TEST_NOW
  })
  exercise = true
  const queued = rig.send('one original message', undefined, { internal: true })
  await queued.result
  await eventually(() => expect(attempts).toBeGreaterThan(0))
  if (mode.startsWith('next-')) {
    await eventually(() => expect(state.runtimeState.startFlights.has(SESSION)).toBe(false))
    expect((await rig.submission(queued.id))?.dispatchState).toBe('pending')
    expect(sendReplayAccount(state.sessions.get(SESSION)!.journal, queued.id)).toEqual({
      variable: 'CODEX_HOME',
      path: selected,
      replayIdentityRequired: true
    })
    if (mode === 'next-flight') {
      selected = join(fx.home, 'b')
    }
    await state.conversationDelivery.loop.wake(SESSION)
  }
  const succeeds =
    mode === 'refused' || mode === 'no-socket' || mode === 'disconnected' || mode === 'retry-same'
  if (succeeds) {
    // `handedOverAt` is saved before the dispatch, so it can't stand in for it.
    await eventually(() =>
      expect(rig!.dispatch.mock.calls.map(([input]) => input.clientMessageId)).toEqual([queued.id])
    )
    expect(attempts).toBe(mode === 'retry-same' ? 3 : 2)
    expect(opened).toBe(mode === 'retry-same' ? 3 : 2)
    await rig.settleAccepted(queued.id, 'fixture-turn')
    await eventually(() =>
      expect(sendReplayAccount(state.sessions.get(SESSION)!.journal, queued.id)).toBeUndefined()
    )
  } else {
    await eventually(() => expect(state.runtimeState.startFlights.has(SESSION)).toBe(false))
    expect(rig.dispatch).not.toHaveBeenCalled()
    expect(opened).toBe(
      mode === 'next-refusal'
        ? 3
        : mode === 'retry-switch' || mode === 'next-flight' || mode.endsWith('reauth')
          ? 2
          : 1
    )
    expect(attempts).toBe(
      mode === 'retry-switch' || mode === 'retry-reauth' || mode.startsWith('next-') ? 3 : 1
    )
  }
  expect(spawnRequests).toBe(mode === 'disconnected' ? 0 : mode === 'next-refusal' ? 2 : 1)
  expect(daemon.liveCount).toBe(0)
})
