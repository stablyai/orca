import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../../app-server/codex-app-server-connection-types'
import type {
  CodexAppServerLaunch,
  openCodexAppServerConnection
} from '../../app-server/codex-app-server-connection'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

export const THREAD_ID = 'thread-abc'

type Route = (params: Record<string, unknown> | undefined) => unknown

type FakeConnection = Omit<CodexAppServerConnection, 'closed'> & {
  closed: boolean
  launch: CodexAppServerLaunch
  handlers: CodexAppServerConnectionHandlers
  calls: { method: string; params?: Record<string, unknown> }[]
}

export function fakeCodex(routes: Record<string, Route> = {}): {
  connections: FakeConnection[]
  openConnection: typeof openCodexAppServerConnection
} {
  const connections: FakeConnection[] = []
  const openConnection: typeof openCodexAppServerConnection = async (launch, handlers = {}) => {
    const connection: FakeConnection = {
      launch,
      handlers,
      calls: [],
      pid: 4321,
      closed: false,
      request: async (method, params) => {
        connection.calls.push({ method, params })
        const route = routes[method]
        return route ? route(params) : {}
      },
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => {
        if (!connection.closed) {
          connection.closed = true
          handlers.onExit?.(new Error('codex app-server connection ended: killed'), {
            expected: true
          })
        }
        return true
      }
    }
    connections.push(connection)
    await handlers.onSpawned?.(connection.pid ?? 0)
    return connection
  }
  routes['thread/start'] ??= () => ({
    thread: { id: THREAD_ID, path: '/rollouts/abc.jsonl' },
    model: 'gpt-live',
    reasoningEffort: 'medium'
  })
  routes['thread/resume'] ??= (params) => ({
    thread: { id: typeof params?.threadId === 'string' ? params.threadId : THREAD_ID },
    model: 'gpt-live',
    reasoningEffort: 'medium'
  })
  return { connections, openConnection }
}

export async function acquired(
  codex: ReturnType<typeof fakeCodex>
): Promise<CodexStructuredSessionAdapter> {
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: 'codex',
      args: ['app-server'],
      cwd: '/work/repo',
      codexHome: null,
      resumeThreadId: null
    }),
    openConnection: codex.openConnection,
    readProcessStartTime: async () => 1_700_000_000_000,
    now: () => 1_700_000_000_500,
    mintAcquisitionGeneration: () => 'generation-1'
  })
  const acquiredSession = await adapter.acquire({
    identity: {
      sessionId: 'session-1',
      workspaceId: 'ws-1',
      hostId: 'host-1',
      agent: 'codex',
      providerHandle: codexProviderHandle(THREAD_ID)
    },
    fence: 7,
    spawnToken: 'spawn-9'
  })
  await adapter.open({
    sessionId: 'session-1',
    fence: 7,
    acquisitionGeneration: acquiredSession.acquisitionGeneration,
    signal: new AbortController().signal
  })
  return adapter
}
