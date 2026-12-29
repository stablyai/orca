import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'
import { resolveOrchestrationParty } from '../../addressing/orchestration-party'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'

// Coordinator chains are a few levels deep; the bound only stops a corrupt cycle.
const MAX_CHAIN = 32

/** The chat an asker acts for: itself, or for a worker, the coordinator at the top of its chain, so an
 *  introduction made in a chat covers the workers started from it. */
export function clientAskRootSession(db: OrchestrationDb, address: string): string {
  let current = address
  const seen = new Set<string>([current])
  for (let depth = 0; depth < MAX_CHAIN; depth += 1) {
    const dispatch = db.dispatchLookup.getLatestDispatchForTerminal(current)
    const coordinator = dispatch ? db.runs.getRun(dispatch.run_id)?.coordinator_handle : null
    if (!coordinator || seen.has(coordinator)) {
      return current
    }
    seen.add(coordinator)
    current = coordinator
  }
  return current
}

/** The agent ID a caller acts for when listing or messaging paired computers: its own chat's agent,
 *  or for a worker, the agent owning the coordinator at the top of its chain. Resolves the caller's
 *  host mailbox address (including minted worker handles and terminal handles) before walking. */
export function clientAskCallerBotId(
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDbForReceipts'>
    }
  },
  caller: string | null | undefined
): string | null {
  if (!caller) {
    return null
  }
  const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  const rawAddress = isOrcaSessionId(caller) ? formatOrcaSessionAddress(caller) : caller
  let address = rawAddress
  if (db) {
    try {
      address = resolveOrchestrationParty(rawAddress, db).address
    } catch {
      address = rawAddress
    }
  }
  const root = db ? clientAskRootSession(db, address) : address
  const sessionId = parseOrcaSessionAddress(root)
  return (sessionId && botOfSession(runtime.parts.bots.records, sessionId)?.id) ?? null
}
