import type {
  OrchestrationCallerShowResult,
  OrchestrationPartyLocationResult,
  OrchestrationSessionActiveRunsResult,
  OrchestrationSessionAddressResult
} from '../../../../../shared/orchestration/orchestration-caller-status'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../../shared/orchestration/orchestration-session-caller-codes'
import {
  PartyLocationParams,
  SessionAddressParams
} from '../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { activeRunIds } from '../../../orchestration/db/runs/active-runs'
import { localOrchestrationCliCommand } from '../../../orchestration/workers/launch/orchestration-cli-command'
import {
  resolveOrcaSessionParty,
  type OrchestrationSessionParty
} from '../../../orchestration/addressing/orchestration-party'
import { locateOrchestrationParty } from '../../../orchestration/addressing/orchestration-party-location'
import { readAgentSessionRecordStore } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { z } from 'zod'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../core'
import { defineOrchestrationMethod } from './access/orchestration-method-access'
import { workspaceTeammateOf } from '../../../../bots/team-share/agent-workspace-tracker'
import { openClosedWorkerTerminal } from './worker/follow-up/closed-worker-terminal'
import { verifyCheckoutIdentity } from '../../../orchestration/workers/checkout-identity'
import { ensureStructuredHostInstalled } from '../structured-sessions/creation/structured-agent-session-gate'

async function locateParty(
  params: z.infer<typeof PartyLocationParams>,
  ctx: RpcContext
): Promise<OrchestrationPartyLocationResult> {
  let records: ReturnType<typeof readAgentSessionRecordStore> = null
  try {
    await ensureStructuredHostInstalled(ctx)
    records = readAgentSessionRecordStore()
  } catch {
    // Terminal routing remains usable when chat records cannot be installed.
  }
  const { runtime } = ctx
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const located = locateOrchestrationParty(
    params.address,
    {
      db,
      records,
      terminalPaneKey: (handle) => runtime.parts.records.getTerminalPaneKey(handle),
      terminalHandleForPaneKey: (paneKey) =>
        runtime.parts.records.getTerminalHandleForPaneKey(paneKey)
    },
    params.messageIds
  )
  const dispatchId = params.address.startsWith('dispatch:')
    ? params.address.slice('dispatch:'.length)
    : null
  const withCheckoutIdentity = await attachCheckoutIdentity(runtime, db, dispatchId, located)
  // Omit owner-pairing peer fingerprints for teammate callers.
  if (!workspaceTeammateOf(ctx)) {
    return withCheckoutIdentity
  }
  const { pairedServerFingerprint: _omit, ...rest } = withCheckoutIdentity
  return rest.location?.kind === 'terminal'
    ? { ...rest, location: { ...rest.location, peerFingerprint: undefined } }
    : rest
}

async function attachCheckoutIdentity(
  runtime: RpcContext['runtime'],
  db: OrchestrationDb | null,
  dispatchId: string | null,
  located: OrchestrationPartyLocationResult
): Promise<OrchestrationPartyLocationResult> {
  if (!db || !dispatchId || located.pairedServer) {
    return located
  }
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const worktreeId =
    located.location?.kind === 'chat'
      ? located.location.worktreeId
      : located.lost === 'terminal'
        ? resource?.worktree_id
        : null
  if (!worktreeId || !resource) {
    return located
  }
  const workspace = await runtime.parts.catalog
    .showManagedTerminalWorkspace(`id:${worktreeId}`, undefined, undefined, true)
    .catch(() => null)
  return {
    ...located,
    checkoutIdentity: verifyCheckoutIdentity({
      recordedInstanceId: resource.worktree_instance_id,
      recordedCreatedAt: resource.created_at,
      workspace
    }),
    ...(resource.worktree_instance_id ? { worktreeInstanceId: resource.worktree_instance_id } : {})
  }
}

/** The terminal worker a lookup answered with, or proved lost. */
function closedWorkerHandle(
  address: string,
  located: OrchestrationPartyLocationResult,
  db: OrchestrationDb
): string | null {
  if (located.location?.kind === 'terminal') {
    // Another server's terminal is that server's to reopen.
    return located.location.environmentId ? null : located.location.handle
  }
  if (located.lost !== 'terminal') {
    return null
  }
  return address.startsWith('dispatch:')
    ? (db.dispatches.getDispatchContextById(address.slice('dispatch:'.length))?.assignee_handle ??
        null)
    : address
}

function sessionParty(sessionId: string, db: OrchestrationDb): OrchestrationSessionParty {
  if (!isOrcaSessionId(sessionId)) {
    throw new OrchestrationError(CODES.unknown, `${sessionId} is not an Orca session ID.`, {
      effectsApplied: false
    })
  }
  return resolveOrcaSessionParty(sessionId, db)
}

export const ORCHESTRATION_CALLER_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.callerShow',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    // Dispatch already admitted the environment's session; do not resolve another caller from params.
    handler: (
      _params,
      { orchestrationCaller, orchestrationCompatibilityEvidence, runtime }
    ): OrchestrationCallerShowResult => ({
      caller:
        orchestrationCaller && orchestrationCaller.kind !== 'peer'
          ? {
              orcaSessionId: formatOrcaSessionAddress(orchestrationCaller.orcaSessionId),
              live: true
            }
          : null,
      // An Orca-launched agent's own pane and launch secret prove it is one; no hook needs to have fired.
      terminal:
        !orchestrationCaller &&
        runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(
          orchestrationCompatibilityEvidence,
          {
            currentRuntimeLaunchSufficient: true
          }
        ) !== null
    })
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionAddress',
    access: { kind: 'reads', targets: { sessionId: 'session' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: SessionAddressParams,
    // Only host records know the chat's /clear root.
    handler: (params, { runtime }): OrchestrationSessionAddressResult => {
      const party = sessionParty(params.sessionId, runtime.parts.orchestration.getOrchestrationDb())
      return { orcaSessionId: formatOrcaSessionAddress(party.orcaSessionId) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.sessionActiveRuns',
    access: { kind: 'localOnly', targets: { sessionId: 'session' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SessionAddressParams,
    handler: (params, { runtime }): OrchestrationSessionActiveRunsResult => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const bound = db.runs.runsBoundToCoordinator(sessionParty(params.sessionId, db))
      return {
        runIds: activeRunIds(
          db,
          bound.map((run) => run.id)
        ),
        cliCommand: localOrchestrationCliCommand()
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.partyLocation',
    // Answered from this Orca's records, as partyOpen is: a paired server's answer is in its own terms.
    access: { kind: 'localOnly', targets: { address: 'party', messageIds: 'message' } },
    permission: 'workspace',
    share: 'not-shared',
    // Sender cards resolve on the host that owns the orchestration records.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PartyLocationParams,
    // Resolve the chat sender's live /clear successor on its owning host.
    handler: (params, ctx): Promise<OrchestrationPartyLocationResult> => locateParty(params, ctx)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.partyOpen',
    access: { kind: 'localOnly', targets: { address: 'party', messageIds: 'message' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PartyLocationParams,
    // The lookup, except that a terminal worker Orca closed resumes its conversation in a new terminal.
    handler: async (params, ctx): Promise<OrchestrationPartyLocationResult> => {
      const located = await locateParty(params, ctx)
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      const handle = db && closedWorkerHandle(params.address, located, db)
      const reopened = handle ? await openClosedWorkerTerminal(ctx.runtime, db, handle) : null
      return reopened ? { location: reopened } : located
    }
  })
]
