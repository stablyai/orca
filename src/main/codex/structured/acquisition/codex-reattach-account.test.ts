import { describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { acquireCodexStructuredSession } from './codex-structured-session-acquire'
import {
  CodexAcquisitionRegistry,
  type CodexSession
} from '../session-lifecycle/codex-structured-session-state'
import { createCodexStructuredNotificationRetry } from '../session-lifecycle/codex-structured-notification-retry'
import { openCodexStructuredSession } from '../session-lifecycle/codex-structured-session-start'
import type { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'

const HOME_A = '/profiles/codex-a'
const HOME_B = '/profiles/codex-b'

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

async function runCodexAcquire(relay?: Partial<NonNullable<CodexAppServerConnection['relay']>>) {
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
      spawnToken: 'spawn-3'
    },
    deps: {
      resolveLaunch: async () => ({
        command: 'codex',
        args: ['app-server'],
        cwd: '/work',
        codexHome: HOME_B,
        resumeThreadId: 'thread-1'
      }),
      openConnection: async (_launch, handlers) => {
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
  it('marks dedicated relayed reattach and pooled rebuilt reattach as reattached, and omits it on fresh launches', async () => {
    const dedicated = await runCodexAcquire({ reattached: true, ownServer: true })
    expect(dedicated.acquisition.reattached).toBe(true)
    expect(dedicated.acquisition.accountHome).toEqual({ variable: 'CODEX_HOME', path: HOME_B })

    const pooled = await runCodexAcquire({ reattached: false, rebuilt: true, ownServer: false })
    expect(pooled.acquisition.reattached).toBe(true)

    const freshRelayed = await runCodexAcquire({
      reattached: false,
      rebuilt: false,
      ownServer: true
    })
    expect(freshRelayed.acquisition.reattached).toBeUndefined()

    const freshDirect = await runCodexAcquire(undefined)
    expect(freshDirect.acquisition.reattached).toBeUndefined()
  })

  it('uses proved openInput.accountHome for CodexSession.codexHome, account, setAccount, and catalogAccess on reattach, and clears them when unknown', async () => {
    const runOpen = async (
      relay: Partial<NonNullable<CodexAppServerConnection['relay']>>,
      accountHome?: { variable: string; path: string }
    ) => {
      const sessions = new Map<string, CodexSession>()
      const setAccount = vi.fn()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only catalog store identity is read by codexAcquireCatalogAccess.
      const modelCatalog = {} as AgentModelCatalogStore
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal open context for Codex reattach account test.
      const start = {
        input: { identity: { sessionId: 's-codex' }, fence: 3 },
        deps: {
          modelCatalog,
          resolveAccountKind: (home: string) => (home === HOME_A ? 'managed' : 'system'),
          logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() }
        },
        launch: {
          command: 'codex',
          args: ['app-server'],
          cwd: '/work',
          codexHome: HOME_B,
          resumeThreadId: 'thread-1'
        },
        account: 'system' as const,
        setAccount,
        sessions,
        acquisitions: { assertCurrent: vi.fn(), deleteIfCurrent: vi.fn() },
        attempt: {
          acquisitionGeneration: 'gen-3',
          exitError: null,
          window: { appliedSettings: { observe: vi.fn() }, prompts: {}, drain: () => [] }
        },
        connection: fakeConnection(relay),
        translator: null,
        dispatchEchoes: {},
        subagentExecutions: {},
        setPrimaryThreadId: vi.fn(),
        forceCloseUnexpected: vi.fn()
      } as unknown as Parameters<typeof openCodexStructuredSession>[0]

      await openCodexStructuredSession(start, {
        sessionId: 's-codex',
        fence: 3,
        acquisitionGeneration: 'gen-3',
        signal: new AbortController().signal,
        ...(accountHome ? { accountHome } : {})
      })
      return { session: sessions.get('s-codex'), setAccount }
    }

    // Dedicated reattach with proved Account A overrides selected Account B.
    const dedicated = await runOpen(
      { reattached: true, ownServer: true },
      { variable: 'CODEX_HOME', path: HOME_A }
    )
    expect(dedicated.session?.codexHome).toBe(HOME_A)
    expect(dedicated.session?.account).toBe('managed')
    expect(dedicated.session?.catalogAccess?.accountHomePath).toBe(HOME_A)
    expect(dedicated.setAccount).toHaveBeenCalledWith('managed')

    // Pooled shared-server reattach (rebuilt: true) behaves identically.
    const pooled = await runOpen(
      { reattached: false, rebuilt: true, ownServer: false },
      { variable: 'CODEX_HOME', path: HOME_A }
    )
    expect(pooled.session?.codexHome).toBe(HOME_A)
    expect(pooled.session?.account).toBe('managed')
    expect(pooled.session?.catalogAccess?.accountHomePath).toBe(HOME_A)
    expect(pooled.setAccount).toHaveBeenCalledWith('managed')

    // Unknown prior launch account (crash-window mismatch or legacy missing): clears codexHome & account.
    const unknown = await runOpen({ reattached: true, ownServer: true }, undefined)
    expect(unknown.session?.codexHome).toBeNull()
    expect(unknown.session?.account).toBeUndefined()
    expect(unknown.session?.catalogAccess).toBeUndefined()
    expect(unknown.setAccount).toHaveBeenCalledWith(undefined)
  })
})
