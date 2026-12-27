// Project older clients' turn items and Google setup fallback text at the RPC boundary.

import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { legacyAgentJournalTurnStatusBody } from '../../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../../../shared/agent-session/agent-session-wire'
import { AGENT_SESSION_TURN_ITEM_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { googleSetupCardOf } from '../../../../../../shared/google/google-setup-card'
import { googleSetupRuns } from '../../../../../google/google-setup-runs'
import { isOlderGooglePhone } from '../../../google-readonly-client'
import type { RpcContext } from '../../../core'

type TurnItemReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities' | 'callerScope'>
const GOOGLE_PHONE_FALLBACK = 'For read-only Gmail, update Orca on your phone.'

export function prepareGooglePhoneProjection(ctx: TurnItemReader): Promise<boolean> | undefined {
  return isOlderGooglePhone(ctx) ? googleSetupRuns().tryLoad() : undefined
}

function readsTurnItems(ctx: TurnItemReader): boolean {
  // An in-process caller is this build; only a negotiated client can predate the item.
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_TURN_ITEM_CAPABILITY) === true
  )
}

function projectItems(
  items: AgentJournalRenderItem[],
  sessionAgent: string | null,
  downgradeTurns: boolean,
  olderGooglePhone: boolean
): AgentJournalRenderItem[] {
  let changed = false
  const projected = items.map((item) => {
    if (downgradeTurns && item.body.kind === 'turn') {
      changed = true
      const { kind: _kind, ...turn } = item.body
      return { ...item, body: legacyAgentJournalTurnStatusBody(turn, item.itemId, sessionAgent) }
    }
    if (olderGooglePhone && item.body.kind === 'status' && !item.body.failure) {
      const card = googleSetupCardOf(item.body)
      const runs = card && googleSetupRuns()
      const run = card && runs && runs.isLoaded() ? runs.get(card.botId) : null
      if (
        card &&
        card.card !== 'connected' &&
        run?.id === card.runId &&
        run.services?.includes('gmail-readonly') &&
        Buffer.byteLength(item.body.text) >= Buffer.byteLength(GOOGLE_PHONE_FALLBACK)
      ) {
        changed = true
        return { ...item, body: { ...item.body, text: GOOGLE_PHONE_FALLBACK } }
      }
    }
    return item
  })
  return changed ? projected : items
}

function projectPage(
  page: AgentSessionHistoryPage,
  sessionAgent: string | null,
  downgradeTurns: boolean,
  olderGooglePhone: boolean
): AgentSessionHistoryPage {
  const items = projectItems(page.items, sessionAgent, downgradeTurns, olderGooglePhone)
  return items === page.items ? page : { ...page, items }
}

/** `sessionAgent` names the agent on a turn whose key does not, such as a command's. */
export function projectTurnItemHistory(
  result: AgentSessionHistoryResult,
  ctx: TurnItemReader,
  sessionAgent: string | null = null
): AgentSessionHistoryResult {
  const downgradeTurns = !readsTurnItems(ctx)
  const olderGooglePhone = isOlderGooglePhone(ctx)
  if (!downgradeTurns && !olderGooglePhone) {
    return result
  }
  const page = projectPage(result.page, sessionAgent, downgradeTurns, olderGooglePhone)
  return page === result.page ? result : { ...result, page }
}

export function projectTurnItemEvent(
  event: AgentSessionSubscribeEvent,
  ctx: TurnItemReader,
  sessionAgent: string | null = null
): AgentSessionSubscribeEvent {
  const downgradeTurns = !readsTurnItems(ctx)
  const olderGooglePhone = isOlderGooglePhone(ctx)
  if (!downgradeTurns && !olderGooglePhone) {
    return event
  }
  if (event.type === 'batch') {
    const items = projectItems(event.batch.items, sessionAgent, downgradeTurns, olderGooglePhone)
    return items === event.batch.items ? event : { ...event, batch: { ...event.batch, items } }
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    const page = projectPage(event.page, sessionAgent, downgradeTurns, olderGooglePhone)
    return page === event.page ? event : { ...event, page }
  }
  return event
}
