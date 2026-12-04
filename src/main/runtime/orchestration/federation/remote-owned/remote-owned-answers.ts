import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  RemoteRuntimeClientError,
  type RemoteRuntimePairingStage
} from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { adoptRemoteAttempt } from '../../db/remote-owned/remote-placements'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { OrchestrationError } from '../../orchestration-error'
import { UnsentRequestError } from '../unsent-request-error'
import { serverAnswered } from './remote-owed-actions'
import type { RemoteForwardKey } from './remote-forward-caller'

const WorktreeEffects = lazyZodSchema(() =>
  z.object({
    effects: z.array(z.unknown())
  })
)
const WorktreeEffect = lazyZodSchema(() =>
  z.object({ kind: z.literal('worktree'), id: z.string().min(1) })
)

/** The workspace a server's start (or follow-up) answer says its worker runs in, created or reused. */
export function answeredWorktreeId(answer: unknown): string | null {
  const parsed = WorktreeEffects.safeParse(answer)
  for (const effect of parsed.success ? parsed.data.effects : []) {
    const worktree = WorktreeEffect.safeParse(effect)
    if (worktree.success) {
      return worktree.data.id
    }
  }
  return null
}

/** A Dispatch the server's answer names (a follow-up it started for the subject) is its; record it
 *  so commands about it route there and it lists under the subject's chat. One the queue recorded
 *  first (an older server's, or a background-wait follow-up) gets what it is missing. */
export function seedNamedDispatches(
  db: OrchestrationDb,
  subject: { link: RemoteRunLinkRow; dispatchId?: string },
  answer: unknown
): void {
  const named: Record<string, unknown> = answer && typeof answer === 'object' ? { ...answer } : {}
  const dispatchId =
    typeof named.dispatchId === 'string' && named.dispatchId !== '' ? named.dispatchId : undefined
  const taskId = typeof named.taskId === 'string' && named.taskId !== '' ? named.taskId : undefined
  if (!dispatchId || !taskId) {
    return
  }
  const seen = { taskId, dispatchId, worktreeId: answeredWorktreeId(answer) }
  runLifecycleWriteTransaction(db.db, 'seed_remote_dispatch', () => {
    const open = getOpenRemoteRunLink(db, subject.link.conversation_id)
    if (open) {
      adoptRemoteAttempt(db, open, { ...seen, earlierDispatchId: subject.dispatchId })
    }
  })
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
}

/**
 * The server's answer, or its error, in the caller's own terms: the caller knows its request ID,
 * not the scoped key the server saw, and its own Run, not the server's; an error names the server
 * it came from so recovery (`request-show --on`) asks there.
 */
export function inServerTerms<T>(value: T, { server, forward, link }: ServerTerms): T {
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
      .filter(([field]) => field !== 'requestSent')
      .map(([field, inner]) => [field, swap(inner)])
    const error = new OrchestrationError(code, String(swap(value.message)), {
      ...Object.fromEntries(data),
      server
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an error answer stays an error, with the same code.
    return error as T
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only string contents change; every shape is kept.
  return swap(value) as T
}
