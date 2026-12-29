import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  ZcodeAppServerConnection,
  ZcodeAppServerHandlers,
  ZcodeAppServerRequestOptions
} from '../app-server/zcode-app-server-connection-types'
import { asJsonRecord, readNonEmptyString } from '../app-server/zcode-json-record'
import type { ZcodeStructuredResolvedLaunch } from './launch/zcode-structured-launch-resolution'
import { ZcodeStructuredSession } from './session-lifecycle/zcode-structured-session'

export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
)

type RpcCall = { method: string; params: unknown }

export function fakeConnection(handler: (method: string, params: unknown) => unknown) {
  const calls: RpcCall[] = []
  const connection: ZcodeAppServerConnection = {
    pid: 1234,
    closed: false,
    spawned: Promise.resolve(),
    stderrTail: () => '',
    request: async <T = unknown>(
      method: string,
      params?: unknown,
      options?: ZcodeAppServerRequestOptions
    ) => {
      calls.push({ method, params })
      options?.onWrite?.()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double returns JSON-RPC reply matching each caller's generic T
      return (await handler(method, params)) as T
    },
    notify: () => {},
    respond: () => {},
    respondWithError: () => {},
    close: async () => true,
    forceClose: async () => true
  }
  return { connection, calls }
}

export const fakeLaunch = (
  overrides: Partial<ZcodeStructuredResolvedLaunch> = {}
): ZcodeStructuredResolvedLaunch => ({
  command: process.execPath,
  args: ['app-server', '--stdio'],
  runtimeKind: 'standalone-cli',
  cwd: '/tmp/workspace',
  env: {},
  envToDelete: [],
  resumeSessionId: null,
  forkedFromSessionId: null,
  readOnly: null,
  mcpServers: [],
  ...overrides
})

export const modeSnapshot = (sessionId: string, mode: string) => ({
  session: { sessionId, mode },
  settings: { permission: { mode }, mode: { current: mode } }
})

export const readModeParam = (params: unknown): string =>
  readNonEmptyString(asJsonRecord(params)?.mode) ?? ''

export const userDispatch = (
  clientMessageId: string,
  blocks: AgentJournalMessageItem['blocks']
) => ({
  sessionId: 'orca-sess',
  fence: 1,
  clientMessageId,
  body: { kind: 'message' as const, role: 'user' as const, blocks }
})

export const createTestSession = (
  launch: ZcodeStructuredResolvedLaunch,
  connection: ZcodeAppServerConnection,
  onHandlers?: (handlers: ZcodeAppServerHandlers) => void
) =>
  new ZcodeStructuredSession('orca-sess', 1, 'gen-1', launch, {
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    eventSink: {
      appendItem: async () => {},
      tryAppendItem: () => ({ accepted: true }),
      written: async () => ({ ok: true })
    },
    onLifecycle: () => {},
    onChildWorkEvidence: () => {},
    onDispatchSettledLate: () => {},
    openConnection: (_launch, handlers = {}) => {
      onHandlers?.(handlers)
      return connection
    }
  })

export const openTestSession = (
  session: ZcodeStructuredSession,
  mode: 'ask' | 'accept-edits' | 'full-access'
) =>
  session.open({
    sessionId: 'orca-sess',
    fence: 1,
    acquisitionGeneration: 'gen-1',
    signal: new AbortController().signal,
    permissionMode: () => mode
  })
