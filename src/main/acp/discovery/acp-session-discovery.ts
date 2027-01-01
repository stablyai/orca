import type { AcpAgentConnection } from '../process/acp-agent-connection'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'
import type { AtRestCommandScan } from '../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpSessionAuthOptions } from '../protocol/acp-session-setup'
import type { AntigravityChatAuthConfig } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { sharedPromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { withAcpSessionOpen, type AcpInstructionsLaunch } from '../launch/acp-instructions'

export type AcpDiscoveryConnection = Pick<
  AcpAgentConnection,
  | 'initialize'
  | 'start'
  | 'deleteSession'
  | 'subscribe'
  | 'close'
  | 'onExit'
  | 'rootVerdict'
  | 'lastCloseResult'
> &
  Partial<Pick<AcpAgentConnection, 'pid' | 'spawned'>>

/** Cancellation stops ownership waits; continuations must still check before effects. */
export async function awaitAcpDiscovery<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return sharedPromiseSettlementWaiters(work).wait({
    signal,
    abortInMicrotask: true,
    createAbortError: () => signal.reason
  })
}

/** Availability can answer before managed teardown; its owner must retain completion. */
export function runAcpSessionDiscovery<T>(
  connection: AcpDiscoveryConnection,
  signal: AbortSignal,
  body: (check: () => void) => Promise<T>
): {
  answer: Promise<T>
  completion: Promise<{ result: ProviderProcessCloseResult | null; error?: unknown }>
} {
  let closing = false
  const check = () => {
    signal.throwIfAborted()
    if (closing) {
      throw new Error('ACP discovery closed')
    }
  }
  const answer = awaitAcpDiscovery(
    Promise.resolve().then(() => {
      check()
      return body(check)
    }),
    signal
  )
  const completion = answer
    .then(
      () => {},
      () => {}
    )
    .then(async () => {
      closing = true
      try {
        await connection.close()
        return { result: connection.lastCloseResult }
      } catch (error) {
        return { result: connection.lastCloseResult, error }
      }
    })
  return { answer, completion }
}

/** Reads the commands a throwaway session reports, deleting it when the agent can; an agent that
 *  cannot is asked only when its caller disposes of the session (`disposableStorage`). */
export async function readAcpSessionCommands(input: {
  connection: AcpDiscoveryConnection
  dialect: AcpDialect
  onInitialize?: (initialized: Awaited<ReturnType<AcpDiscoveryConnection['initialize']>>) => void
  cwd: string
  signal: AbortSignal
  check: () => void
  disposableStorage: boolean
  aroundSessionOpen?: AcpInstructionsLaunch['aroundSessionOpen']
  /** The session this scan started, for a caller that disposes of it. */
  onSession?: (sessionId: string) => void
  auth?: {
    spec: AcpLaunchSpec
    env: Readonly<Record<string, string>>
    antigravityChatAuth?: AntigravityChatAuthConfig
  }
  logger?: StructuredAgentSessionLogger
}): Promise<AtRestCommandScan> {
  const { connection, signal, check } = input
  const options = new AcpStructuredOptions(input.dialect)
  let nativeId: string | undefined
  let opened: string | undefined
  let deletes = false
  let provisional:
    | { sessionId: string; commands: Parameters<AcpStructuredOptions['adoptCommands']>[0] }
    | undefined
  let reported: () => void = () => {}
  const ready = new Promise<void>((resolve) => {
    reported = resolve
  })
  const unsubscribe = connection.subscribe((event) => {
    if (
      signal.aborted ||
      event.kind !== 'known' ||
      event.notification.update.sessionUpdate !== 'available_commands_update'
    ) {
      return
    }
    const { sessionId, update } = event.notification
    if (nativeId !== undefined && sessionId !== nativeId) {
      return
    }
    provisional = { sessionId, commands: update.availableCommands }
    if (nativeId !== undefined) {
      options.adoptCommands(update.availableCommands)
      reported()
    }
  })
  try {
    const initialized = await awaitAcpDiscovery(connection.initialize(), signal)
    input.onInitialize?.(initialized)
    options.adoptInitialize(initialized)
    check()
    deletes = Boolean(initialized.agentCapabilities?.sessionCapabilities?.delete)
    if (!deletes && !input.disposableStorage) {
      return { commands: undefined, fromAgent: false }
    }
    const starting = withAcpSessionOpen(input, input.cwd, async () => {
      check()
      const session = await connection.start({
        cwd: input.cwd,
        mcpServers: [],
        ...(input.auth
          ? acpSessionAuthOptions(
              input.auth.spec,
              initialized,
              input.auth.env,
              input.auth.antigravityChatAuth
            )
          : {})
      })
      opened = session.sessionId
      input.onSession?.(session.sessionId)
      return session
    })
    const started = await awaitAcpDiscovery(starting, signal)
    nativeId = started.sessionId
    check()
    if (provisional?.sessionId === nativeId) {
      options.adoptCommands(provisional.commands)
      reported()
    }
    await awaitAcpDiscovery(ready, signal)
    check()
    return { commands: options.readCommands(), fromAgent: true }
  } finally {
    // Best effort: a cancel during the hook's undo can close the agent before the delete lands.
    if (deletes && opened !== undefined) {
      await connection.deleteSession(opened).catch((error: unknown) => {
        input.logger?.warn('ACP command discovery kept its session', {
          scope: 'acp-command-discovery',
          error
        })
      })
    }
    unsubscribe()
  }
}
