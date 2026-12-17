import { describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { acquireCodexStructuredSession } from './codex-structured-session-acquire'
import {
  CodexAcquisitionRegistry,
  type CodexSession
} from '../session-lifecycle/codex-structured-session-state'
import { createCodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import * as adapterErrors from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'

const HOME_A = '/profiles/codex-a'
const HOME_B = '/profiles/codex-b'
let spawns = 0

function fakeConnection(
  relay?: Partial<NonNullable<CodexAppServerConnection['relay']>>
): CodexAppServerConnection {
  return {
    pid: 4242,
    closed: false,
    request: vi.fn(async (method: string) => {
      if (method === 'thread/resume' || method === 'thread/start') {
        return { thread: { id: 'thread-1', turns: [] }, model: 'gpt-5', serviceTier: null }
      }
      return {}
    }),
    notify: vi.fn(),
    respond: vi.fn(() => true),
    respondWithError: vi.fn(),
    close: vi.fn(async () => true),
    ...(relay
      ? {
          relay: {
            reattached: false,
            ownServer: true,
            releaseOutput: vi.fn(),
            endedWork: () => undefined,
            openWork: () => undefined,
            ...relay
          }
        }
      : {})
  }
}

async function runCodexAcquire(
  relay?: Partial<NonNullable<CodexAppServerConnection['relay']>>,
  fence?: { path: string; codexHome: string | null }
) {
  const acquisitions = new CodexAcquisitionRegistry()
  const sessions = new Map<string, CodexSession>()
  const notificationRetries = createCodexStructuredNotificationRetry({
    sessionFor: (id) => sessions.get(id),
    translate: () => ({ accepted: true })
  })
  const connection = fakeConnection(relay)
  const acquisition = await acquireCodexStructuredSession({
    input: {
      identity: {
        sessionId: 'session-codex',
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: null
      },
      fence: 3,
      spawnToken: 'spawn-3',
      ...(fence ? { accountFence: { variable: 'CODEX_HOME', path: fence.path } } : {})
    },
    deps: {
      modelCatalog: new AgentModelCatalogStore(),
      resolveLaunch: async () => ({
        command: 'codex',
        args: ['app-server'],
        cwd: '/work',
        codexHome: fence ? fence.codexHome : HOME_B,
        resumeThreadId: 'thread-1'
      }),
      openConnection: async (_launch, handlers) => {
        spawns += 1
        await handlers?.onSpawned?.(4242)
        return connection
      },
      readProcessStartTime: async () => 1_000,
      mintAcquisitionGeneration: () => 'gen-3',
      resolveAccountKind: (home) => (home === HOME_A ? 'managed' : 'system')
    },
    sessions,
    acquisitions,
    notificationRetries,
    deliver: (_window, _sessionId, event) => event(),
    handleServerRequest: vi.fn(),
    handleUnhandledFrame: vi.fn(),
    forceCloseUnexpected: vi.fn(async () => true)
  })
  return { acquisition, acquisitions, sessions }
}

describe('Codex reattach account attribution', () => {
  it.each([
    ['dedicated', { reattached: true }, HOME_A],
    ['pooled', { rebuilt: true, ownServer: false }, HOME_A],
    ['unknown', { reattached: true }, null],
    ['fresh relay', { reattached: false }, HOME_B],
    ['direct', undefined, HOME_B]
  ] as const)('opens the %s session under its proved account', async (_, relay, home) => {
    const { acquisition, acquisitions, sessions } = await runCodexAcquire(relay)
    if (home === HOME_B) {
      expect(acquisition.launchAccount).toEqual({
        kind: 'fresh',
        route: 'unknown',
        accountHome: { variable: 'CODEX_HOME', path: HOME_B }
      })
    } else {
      expect(acquisition.launchAccount).toEqual({ kind: 'kept' })
    }
    const id = 'session-codex'
    await acquisitions.get(id)!.open!({
      sessionId: id,
      fence: 3,
      acquisitionGeneration: acquisition.acquisitionGeneration,
      signal: new AbortController().signal,
      ...(home ? { accountHome: { variable: 'CODEX_HOME', path: home } } : {})
    })
    const session = sessions.get(id)
    expect(session?.codexHome).toBe(home)
    expect(session?.account).toBe(home === HOME_A ? 'managed' : home ? 'system' : undefined)
    expect(session?.catalogAccess?.accountHomePath).toBe(home ?? undefined)
  })

  it.each([
    ['another home', HOME_A, HOME_B, true],
    ['the fence default home', getSystemCodexHomePath(), null, false]
  ] as const)('fences a start launching on %s', async (_, path, codexHome, refused) => {
    spawns = 0
    const run = runCodexAcquire(undefined, { path, codexHome })
    const fenced = await run.then(() => false, adapterErrors.isLaunchAccountFenced)
    expect([fenced, spawns]).toEqual([refused, refused ? 0 : 1])
  })
})
