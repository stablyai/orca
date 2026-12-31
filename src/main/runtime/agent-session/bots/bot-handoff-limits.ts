import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { liveLineageSession } from '../../orchestration/mailbox/questions/question-party-facts'

// A cancelled switch needn't start another turn. Recover the same pending handoffs on host install.
export function watchBotHandoffLimits(runtime: OrcaRuntimeService, db: OrchestrationDb) {
  let stop: (() => void) | undefined
  const follow = () => {
    stop?.()
    const host = getStructuredAgentSessionHost()
    if (!host?.usageLimitContinue) {
      return
    }
    let active = true
    const check = async (sessionId: string) => {
      const agent = host.deps.store.getConversation(sessionId)?.provider
      if (!agent) {
        return
      }
      const reads = await host.journalReads(sessionId)
      const latest = async () => {
        const cut = await reads.usageLimitSweepCut()
        return cut?.signedOut?.turnItemId ?? cut?.turnItemId
      }
      const id = await latest()
      if (!id) {
        return
      }
      const { settleBotRequestFailure } =
        await import('../../rpc/methods/orchestration/messaging/bot-request-outcome')
      if (active) {
        await settleBotRequestFailure(
          runtime,
          {
            sessionId,
            agent,
            id,
            kind: 'turn',
            outcome: 'failure',
            read: () => reads.requestFailure('turn', id)
          },
          async () => (await latest()) === id && active && !db.isClosed
        )
      }
    }
    const changed = (only?: string) => {
      if (db.isClosed) {
        return
      }
      const rows = db.db
        .prepare(`SELECT DISTINCT m.to_handle FROM open_bot_requests o
        CROSS JOIN bot_requests r ON r.message_id=o.message_id
        CROSS JOIN messages m ON m.id=o.message_id WHERE r.purpose='handoff' AND m.read=1`)
        .all()
      for (const row of rows) {
        const root = parseOrcaSessionAddress(String(row.to_handle))
        if (!root) {
          continue
        }
        const id = liveLineageSession(root)
        if (!only || only === id) {
          void check(id).catch((error: unknown) =>
            console.warn('[bots] could not check a held handoff', error)
          )
        }
      }
    }
    const unsubscribe = host.usageLimitContinue.onDispositionChange(changed)
    stop = () => {
      active = false
      unsubscribe()
    }
    changed()
  }
  follow()
  const unregister = onStructuredAgentSessionHostChanged(follow)
  return () => {
    unregister()
    stop?.()
  }
}
