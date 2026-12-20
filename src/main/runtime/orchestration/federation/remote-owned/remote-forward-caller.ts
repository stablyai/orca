import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { remoteForwardRequestId } from './remote-owned-calls'

/**
 * Who is asking, as a retry of the same request must find it again: the caller's session, else
 * its terminal's pane, which survives a restart, else the person at this Orca outside any terminal.
 * Never one shared identity for every terminal, so two callers reusing an ID never collide.
 */
export function remoteForwardCallerNamespace(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getTerminalPaneKey'>,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  callerHandle: string | undefined
): string {
  const session = ctx.orchestrationCaller?.orcaSessionId
  if (session) {
    return `session:${session}`
  }
  const handle = callerHandle ?? ctx.orchestrationCompatibilityEvidence?.terminalHandle
  const pane =
    ctx.orchestrationCompatibilityEvidence?.paneKey ??
    (handle ? runtime.getTerminalPaneKey(handle) : null)
  return pane
    ? `pane:${pane}`
    : `local:${runtime.getOrchestrationDb().getOrCreateLocalMutationCallerFingerprint()}`
}

/** The key a forwarded call goes out under, and how to say it back in the caller's own terms. */
export type RemoteForwardKey = { key: string; requestId: string }

export function remoteForwardKey(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getTerminalPaneKey'>,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  callerHandle: string | undefined,
  requestId: string | undefined
): RemoteForwardKey | undefined {
  return requestId
    ? {
        key: remoteForwardRequestId(
          remoteForwardCallerNamespace(runtime, ctx, callerHandle),
          requestId
        ),
        requestId
      }
    : undefined
}

/** A retry or receipt lookup for a start this Orca already took locally stays local, whatever the server runs now. */
export function holdsLocalMutationReceipt(
  db: OrchestrationDb,
  ctx: Pick<RpcContext, 'authenticatedCallerFingerprint'>,
  requestId: string | undefined
): boolean {
  const caller =
    ctx.authenticatedCallerFingerprint ?? db.getOrCreateLocalMutationCallerFingerprint()
  return requestId !== undefined && db.getMutationReceipt(caller, requestId) !== undefined
}

/**
 * Resolve the forwarded key for `orchestration.requestShow --on <server>`: callers with a session
 * or terminal env derive their exact namespace directly; a local shell caller that started
 * `worker-start --on <server> --from <handle>` outside that pane matches its recorded placement key
 * so `request-show` looks up the same key the start sent.
 */
export function resolveRequestShowForwardKey(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'getTerminalPaneKey'>,
  db: OrchestrationDb,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  environmentId: string,
  requestId: string | undefined
): RemoteForwardKey {
  const id = requestId ?? randomUUID()
  const direct = remoteForwardKey(runtime, ctx, undefined, id)!
  if (
    ctx.orchestrationCaller?.orcaSessionId ||
    ctx.orchestrationCompatibilityEvidence?.paneKey ||
    ctx.orchestrationCompatibilityEvidence?.terminalHandle
  ) {
    return direct
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT returns the two non-null string columns from remote_placements.
  const rows = db.db
    .prepare(
      `SELECT request_key, creator_pane_key FROM remote_placements
       WHERE environment_id = ? AND creator_pane_key IS NOT NULL`
    )
    .all(environmentId) as { request_key: string; creator_pane_key: string }[]
  for (const row of rows) {
    const candidate = remoteForwardRequestId(`pane:${row.creator_pane_key}`, id)
    if (candidate === row.request_key) {
      return { key: candidate, requestId: id }
    }
  }
  return direct
}
