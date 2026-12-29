import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { remoteForwardRequestId } from './remote-owned-calls'

/**
 * Who is asking, as a retry of the same request must find it again: the caller's session, else
 * its terminal's pane, which survives a restart, else the person at this Orca outside any terminal.
 * Never one shared identity for every terminal, so two callers reusing an ID never collide.
 */
export function remoteForwardCallerNamespace(
  runtime: {
    parts: {
      records: Pick<TerminalRecordsPart, 'getTerminalPaneKey'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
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
    (handle ? runtime.parts.records.getTerminalPaneKey(handle) : null)
  return pane
    ? `pane:${pane}`
    : `local:${runtime.parts.orchestration.getOrchestrationDb().mutationReceipts.getOrCreateLocalMutationCallerFingerprint()}`
}

/** The key a forwarded call goes out under, and how to say it back in the caller's own terms. */
export type RemoteForwardKey = { key: string; requestId: string }

export function remoteForwardKey(
  runtime: {
    parts: {
      records: Pick<TerminalRecordsPart, 'getTerminalPaneKey'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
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
    ctx.authenticatedCallerFingerprint ??
    db.mutationReceipts.getOrCreateLocalMutationCallerFingerprint()
  return (
    requestId !== undefined &&
    db.mutationReceipts.getMutationReceipt(caller, requestId) !== undefined
  )
}

/**
 * The key a start went out under, for `request-show --on <server>`. A shell outside any terminal may
 * have started it with `--from <handle>`, which the lookup does not carry, so its placement names the pane.
 */
export function resolveRequestShowForwardKey(
  runtime: {
    parts: {
      records: Pick<TerminalRecordsPart, 'getTerminalPaneKey'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  environmentId: string,
  requestId: string
): RemoteForwardKey {
  const evidence = ctx.orchestrationCompatibilityEvidence
  const identified =
    ctx.orchestrationCaller?.orcaSessionId || evidence?.paneKey || evidence?.terminalHandle
  return {
    key:
      (identified
        ? undefined
        : paneScopedPlacementKey(
            runtime.parts.orchestration.getOrchestrationDb(),
            environmentId,
            requestId
          )) ??
      remoteForwardRequestId(remoteForwardCallerNamespace(runtime, ctx, undefined), requestId),
    requestId
  }
}

function paneScopedPlacementKey(
  db: OrchestrationDb,
  environmentId: string,
  requestId: string
): string | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT names exactly these two columns, and the filter drops null panes.
  const placements = db.db
    .prepare(
      `SELECT request_key, creator_pane_key FROM remote_placements
       WHERE environment_id = ? AND creator_pane_key IS NOT NULL ORDER BY rowid DESC`
    )
    .all(environmentId) as { request_key: string; creator_pane_key: string }[]
  const keyByPane = new Map<string, string>()
  for (const { request_key, creator_pane_key: pane } of placements) {
    const key = keyByPane.get(pane) ?? remoteForwardRequestId(`pane:${pane}`, requestId)
    if (key === request_key) {
      return key
    }
    keyByPane.set(pane, key)
  }
  return undefined
}
