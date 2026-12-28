import { AcpRpcError } from '../transport/acp-errors'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import { GROK_TEXT_TASK_ENV } from '../../grok/grok-text-task'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { STRUCTURED_CHILD_ENV_TO_DELETE } from '../../runtime/agent-session/environment/structured-session-child-env'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { rm } from 'node:fs/promises'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type {
  RequestPermissionRequest,
  RequestPermissionResponse
} from '../generated/acp-protocol.generated'

const envelope = lazyZodSchema(() => z.looseObject({ sessionId: z.string() }))

export function denyAcpTextTaskPermission(
  request: RequestPermissionRequest
): RequestPermissionResponse {
  const denied = request.options.find((option) => option.kind === 'reject_once')
  return {
    outcome: denied ? { outcome: 'selected', optionId: denied.optionId } : { outcome: 'cancelled' }
  }
}

export function acpTextTaskCompletion(
  dialect: AcpLaunchSpec['dialect'],
  sessionId: string,
  promptId: string,
  method: string,
  params: unknown
): { stopReason: string } | undefined {
  if (!sessionId || envelope.safeParse(params).data?.sessionId !== sessionId) {
    return undefined
  }
  const completion = dialect.textTaskCompletion?.(method, params)
  if (completion?.promptId === promptId) {
    return completion
  }
  const mapped = dialect.notification?.(method, params, Date.now())
  return mapped?.disposition === 'map' && mapped.turn === promptId && !mapped.replay && mapped.end
    ? mapped.end
    : undefined
}

/** The reply text an event adds; the agent's own retry and failure notices add none. */
export function acpTextTaskReply(
  dialect: AcpLaunchSpec['dialect'],
  event: AcpSessionEvent
): { text: string; failureNotice: boolean } {
  const notification = event.kind === 'known' ? event.notification : undefined
  const update = notification?.update
  if (
    update?.sessionUpdate !== 'agent_message_chunk' ||
    update.content.type !== 'text' ||
    dialect.providerRetry?.(update)
  ) {
    return { text: '', failureNotice: false }
  }
  const mapped = dialect.notification?.('session/update', notification, Date.now())
  // A commitOnlyOnFailure notice is model text unless the prompt itself rejects.
  const failureNotice =
    mapped?.disposition === 'map' && mapped.failure !== undefined && !mapped.commitOnlyOnFailure
  return { text: failureNotice ? '' : update.content.text, failureNotice }
}

export const TASK_ENV_TO_DELETE = [
  ...STRUCTURED_CHILD_ENV_TO_DELETE,
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_CHAT_SCRATCH_DIR',
  'ORCA_CHAT_VISUALS_DIR'
]

export async function cleanupAcpTextTaskProtocol(
  work: () => Promise<unknown>,
  logger: AcpStructuredSessionAdapterDeps['logger']
): Promise<void> {
  try {
    await waitForPromiseWithSignal(work(), AbortSignal.timeout(2_000))
  } catch {
    // A closed connection's error carries the agent's stderr, so only the fixed line is logged.
    logger?.warn('Naming helper protocol cleanup failed', { scope: 'acp-text-task' })
  }
}

export function acpTextTaskArgs(spec: AcpLaunchSpec): string[] {
  const args = spec.args({ fullAccess: false, pluginDirs: [] })
  if (spec.agent === 'grok') {
    args.splice(1, 0, '--no-leader')
    args.unshift('--permission-mode', 'default')
  }
  return args
}

export function acpTextTaskEnv(
  agent: AcpLaunchSpec['agent'],
  env: Record<string, string>
): Record<string, string> {
  return agent === 'grok' ? { ...env, ...GROK_TEXT_TASK_ENV } : env
}

export function cleanupGrokTextTaskSession(
  server: AcpStructuredConnection,
  sessionId: string,
  cwd: string | undefined,
  logger: AcpStructuredSessionAdapterDeps['logger']
): Promise<void> {
  return cleanupAcpTextTaskProtocol(
    () => server.requestSessionFreeExtension('_x.ai/session/delete', { sessionId, cwd }, 2_000),
    logger
  )
}

export function rejectAcpTextTaskWork(failed: AbortController): never {
  const error = new AcpRpcError(-32601, 'Tools and user input are unavailable during chat naming')
  failed.abort(error)
  throw error
}

export async function closeAcpTextTaskConnection(input: {
  connection: AcpStructuredConnection | undefined
  sessionId: string
  completed: boolean
  headless: boolean
  agent: AcpLaunchSpec['agent']
  cwd: string | undefined
  logger: AcpStructuredSessionAdapterDeps['logger']
}): Promise<void> {
  const { connection, sessionId, completed, headless, agent, cwd, logger } = input
  if (!connection) {
    return
  }
  if (sessionId) {
    if (!completed && !headless) {
      await cleanupAcpTextTaskProtocol(() => connection.cancel(), logger)
    }
    if (agent === 'grok') {
      await cleanupGrokTextTaskSession(connection, sessionId, cwd, logger)
    }
  }
  if (!(await connection.close().catch(() => false))) {
    logger?.warn('Naming helper exit is unproven; retained for cleanup', {
      scope: 'acp-text-task'
    })
  }
}

export async function removeAcpTextTaskDir(
  cwd: string | undefined,
  logger: AcpStructuredSessionAdapterDeps['logger']
): Promise<void> {
  if (!cwd) {
    return
  }
  // The error names the temp path; the fixed line is enough to find the leftover.
  await rm(cwd, { recursive: true, force: true }).catch(() =>
    logger?.warn('Naming helper files could not be removed', { scope: 'acp-text-task' })
  )
}
