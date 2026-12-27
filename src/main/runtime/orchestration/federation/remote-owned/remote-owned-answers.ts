import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { z } from 'zod'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import type { OrchestrationMethodAccessDeclaration } from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { stripAnsiEscapeSequences } from '../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayBlock } from '../../../../../shared/text/display-text-safety'
import {
  RemoteRuntimeClientError,
  type RemoteRuntimePairingStage
} from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import { isRemoteServerUnreachable } from './remote-server-unreachable'
import { OrchestrationError } from '../../orchestration-error'
import { UnsentRequestError } from '../unsent-request-error'
import { serverAnswered } from './remote-owed-actions'
import type { RemoteForwardKey } from './remote-forward-caller'

const WorktreeEffects = lazyZodSchema(() =>
  z.object({
    effects: z.array(z.unknown())
  })
)
const WorktreeEffect = lazyZodSchema(() => {
  // Ignore malformed or oversized details independently, without losing the workspace ID.
  const name = z.string().min(1).max(1024).optional().catch(undefined)
  return z.object({
    kind: z.literal('worktree'),
    id: z.string().min(1),
    path: z
      .string()
      .max(32_768)
      .refine((path) => isRuntimePathAbsolute(path))
      .optional()
      .catch(undefined),
    displayName: name,
    name
  })
})

/** A server's receipt for a worker start: the Dispatch it started, for which Task and Run. */
export const StartedOnServer = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1),
    taskId: z.string().min(1).optional(),
    run: z.object({ id: z.string().min(1) }).optional(),
    agent: z.string().nullable().optional(),
    launch: z.unknown().optional(),
    state: z.string().optional()
  })
)

// Only a failed start's answer names the stage that failed; an unknown outcome waits for the queue.
const FailedStart = lazyZodSchema(() =>
  z.object({
    state: z.literal('failed'),
    failedStage: z.string().trim().min(1),
    lastError: z.unknown().optional(),
    circuitBroken: z.boolean().optional()
  })
)

/** A peer's error is stored as the attempt's failure and its Task's result here. */
const START_FAILURE_MAX_CHARS = 4_000

/** A failed start's error and breaker state when the receipt proves the start failed there.
 *  Read apart from the receipt's identity, so a malformed diagnostic never costs it. */
export function failedStartOutcome(
  receipt: unknown
): { failure: string; circuitBroken?: boolean } | undefined {
  const failed = FailedStart.safeParse(receipt)
  if (!failed.success) {
    return undefined
  }
  const error = typeof failed.data.lastError === 'string' ? failed.data.lastError : ''
  return {
    failure: toSafeDisplayBlock(stripAnsiEscapeSequences(error)).slice(0, START_FAILURE_MAX_CHARS),
    ...(failed.data.circuitBroken ? { circuitBroken: true } : {})
  }
}

/** This Orca's caller, Run, server and local question fields mean nothing there: the server names the caller itself. */
export function paramsForServer(
  access: OrchestrationMethodAccessDeclaration,
  values: Record<string, unknown>
): Record<string, unknown> {
  const local = new Set<string>(
    [
      access.caller,
      access.callerPane,
      access.server,
      'forQuestion',
      ...Object.entries(access.targets)
        .filter(([, kind]) => kind === 'run')
        .map(([field]) => field)
    ].filter((field): field is string => field !== undefined)
  )
  return Object.fromEntries(Object.entries(values).filter(([field]) => !local.has(field)))
}

/** The workspace a server's start (or follow-up) answer says its worker runs in, created or reused. */
export function answeredWorktree(answer: unknown) {
  const parsed = WorktreeEffects.safeParse(answer)
  for (const effect of parsed.success ? parsed.data.effects : []) {
    const worktree = WorktreeEffect.safeParse(effect)
    if (worktree.success) {
      const { id, path, displayName, name } = worktree.data
      return { worktreeId: id, worktreePath: path, worktreeName: displayName ?? name }
    }
  }
  return {}
}

/** The server got nothing, or never answered, so whatever the call did there is unknown here. */
export function serverNeverAnswered(error: unknown): boolean {
  return !serverAnswered(error)
}

const BEFORE_AUTHENTICATED: ReadonlySet<RemoteRuntimePairingStage> = new Set([
  'connect',
  'host-identity',
  'access-grant'
])

/** Only the handshake leaves before the server authenticates this Orca, so a call that failed sooner never reached it. */
export function failedBeforeSending(error: unknown): boolean {
  return (
    error instanceof UnsentRequestError ||
    (error instanceof RemoteRuntimeClientError &&
      error.pairingStage !== undefined &&
      BEFORE_AUTHENTICATED.has(error.pairingStage))
  )
}

export function errorData(error: unknown): Record<string, unknown> | undefined {
  const data = error instanceof Error && 'data' in error ? error.data : undefined
  return data && typeof data === 'object' && !Array.isArray(data)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a non-array object's own fields, read as unknowns.
      (data as Record<string, unknown>)
    : undefined
}

/** What the server's answer says that this Orca says otherwise. */
export type ServerTerms = {
  server: string
  forward?: RemoteForwardKey
  /** The link the call went under: the server's Run for it is this Orca's Run here. */
  link?: { peer_run_id: string | null; run_id: string }
  /** The error is a start this command never sent. */
  neverSent?: boolean
}

/**
 * The server's answer, or its error, in the caller's own terms: the caller knows its request ID,
 * not the scoped key the server saw, and its own Run, not the server's; an error names the server
 * it came from so recovery (`request-show --on`) asks there.
 */
export function inServerTerms<T>(value: T, { server, forward, link, neverSent }: ServerTerms): T {
  const pairs: [string, string][] = []
  if (forward) {
    pairs.push([forward.key, forward.requestId])
  }
  if (link?.peer_run_id) {
    pairs.push([link.peer_run_id, link.run_id])
  }
  const swap = (item: unknown): unknown => {
    if (typeof item === 'string') {
      return pairs.reduce((text, [from, to]) => text.split(from).join(to), item)
    }
    if (Array.isArray(item)) {
      return item.map(swap)
    }
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([field, inner]) => [field, swap(inner)]))
    }
    return item
  }
  if (value instanceof Error) {
    const code = 'code' in value && typeof value.code === 'string' ? value.code : 'runtime_error'
    // Downstream frame custody cannot prove the caller's request was unsent.
    const data = Object.entries(errorData(value) ?? {})
      .filter(([field]) => field !== 'requestSent' && field !== 'startSent')
      .map(([field, inner]) => [field, swap(inner)])
    const error = new OrchestrationError(code, String(swap(value.message)), {
      ...Object.fromEntries(data),
      server,
      ...(neverSent && isRemoteServerUnreachable(value) ? { startSent: false } : {})
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an error answer stays an error, with the same code.
    return error as T
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only string contents change; every shape is kept.
  return swap(value) as T
}

export function isSessionAddress(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
}

export function stringField(values: Record<string, unknown>, field: string): string | undefined {
  const value = values[field]
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function numberField(values: Record<string, unknown>, field: string): number | undefined {
  const value = values[field]
  return typeof value === 'number' ? value : undefined
}
