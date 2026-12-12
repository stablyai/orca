import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal
} from '../db/remote-owned/remote-dispatch-records'
import {
  bindGatewayLaunchBranch,
  getCredentialGateway
} from '../../../credential-gateway/credential-gateway-runtime'
import { deleteStoredGatewayLaunches } from '../../../credential-gateway/credential-gateway-launch-store'
import { grantIdFor } from './worker-account-grant-send'
import { startGatewayGrantIds } from './worker-review-grants'
import { allWorkerAccountHandoutGrantIds } from './worker-account-handouts'
import { isWorkerFleetOn } from '../federation/worker-fleet-switch'

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

const SettledState = lazyZodSchema(() => z.object({ dispatchId: z.string().min(1) }))

/**
 * After an item from a paired host is imported: a worker of this coordinator that settled there
 * loses its gateway tokens at once, so nothing on that host can use this coordinator's accounts for it.
 */
export function revokeGatewayTokensOfSettledWorker(
  db: OrchestrationDb,
  item: { conversationId: string; payload: string }
): number {
  const gateway = getCredentialGateway()
  const parsed = SettledState.safeParse(parseJson(item.payload))
  if (!gateway || !parsed.success) {
    return 0
  }
  const dispatch = getRemoteDispatch(db, parsed.data.dispatchId)
  if (!dispatch || dispatch.conversation_id !== item.conversationId) {
    return 0
  }
  return isRemoteDispatchTerminal(dispatch)
    ? revokeGatewayTokensOfDispatch(db, item.conversationId, dispatch.dispatch_id)
    : 0
}

/**
 * Ends every gateway token this coordinator ever gave one remote worker (its start's grant and each
 * switch's): when it settles there, when this coordinator stops or abandons it, or when a move
 * supersedes it. Its agent then gets no more answers on this coordinator's accounts.
 */
export function revokeGatewayTokensOfDispatch(
  db: OrchestrationDb,
  conversationId: string,
  dispatchId: string
): number {
  const grantIds = allWorkerAccountHandoutGrantIds(
    db,
    conversationId,
    dispatchId,
    startGatewayGrantIds
  )
  const gateway = getCredentialGateway()
  // With the credential gateway off its stored launches are revoked directly, so they never come back on start.
  return gateway
    ? grantIds.reduce((revoked, grantId) => revoked + gateway.tokens.revokeGrant(grantId), 0)
    : deleteStoredGatewayLaunches(db, { grantIds })
}

/** What an imported item from a paired host means for the accounts this coordinator handed out. */
export function afterWorkerItemImported(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  item: {
    conversationId: string
    messageId: string
    dispatchId?: string
    payload: string
  }
): void {
  if (!isWorkerFleetOn(runtime)) {
    return
  }
  revokeGatewayTokensOfSettledWorker(db, item)
}

/** Binds a remote worker's gateway launches to its branch, once its host reports it (the start's
 *  worktree, or the branch a move restored onto): its git pushes may update only that branch. */
export function bindGatewayLaunchBranchForDispatch(
  db: OrchestrationDb,
  conversationId: string,
  dispatchId: string,
  branch: string
): number {
  const dispatch = getRemoteDispatch(db, dispatchId)
  if (dispatch?.conversation_id !== conversationId) {
    return 0
  }
  return bindGatewayLaunchBranch(
    allWorkerAccountHandoutGrantIds(db, conversationId, dispatchId, (key) => [grantIdFor(key)]),
    branch,
    { dispatchId, taskId: dispatch.task_id }
  )
}
