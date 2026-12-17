// Remove when every supported release reads resultsTo 'owner' (BOTS_RESULTS_TO_OWNER_CAPABILITY).
import { BOTS_RESULTS_TO_OWNER_CAPABILITY } from '../../../shared/bot-runtime-capabilities'
import { botResultsPlace, type AutomationBotResultsTo } from '../../../shared/automation-bot-target'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionAttachResult,
  AgentSessionHistoryPage,
  AgentSessionHistoryResult,
  AgentSessionMutationResult,
  AgentSessionSubscribeEvent
} from '../../../shared/agent-session/agent-session-wire'
import type { RpcContext } from './core'

export type OwnerResultsReader = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

const OWNER_LABEL = botResultsPlace('owner')
// Non-empty channel keeps older editors saveable; ref 'owner' cannot collide with slack:* refs,
// so automation.update restores 'owner' if an older client echoes it back unchanged.
export const PROJECTED_OWNER_RESULTS_TO = {
  channel: OWNER_LABEL,
  ref: 'owner',
  label: OWNER_LABEL
} as const

export function readsOwnerResultsTo(context: OwnerResultsReader): boolean {
  return (
    (context.clientKind === undefined && context.clientCapabilities === undefined) ||
    context.clientCapabilities?.includes(BOTS_RESULTS_TO_OWNER_CAPABILITY) === true
  )
}

export function resultsToForClient(
  resultsTo: AutomationBotResultsTo,
  context: OwnerResultsReader
): AutomationBotResultsTo {
  return resultsTo === 'owner' && !readsOwnerResultsTo(context)
    ? { ...PROJECTED_OWNER_RESULTS_TO }
    : resultsTo
}

export function restoreOwnerResultsTo(
  next: AutomationBotResultsTo | undefined,
  saved: AutomationBotResultsTo | undefined,
  context: OwnerResultsReader
): AutomationBotResultsTo | undefined {
  if (saved !== 'owner' || readsOwnerResultsTo(context) || typeof next !== 'object' || !next) {
    return next
  }
  return 'channel' in next &&
    next.channel === PROJECTED_OWNER_RESULTS_TO.channel &&
    next.ref === PROJECTED_OWNER_RESULTS_TO.ref &&
    next.label === PROJECTED_OWNER_RESULTS_TO.label
    ? 'owner'
    : next
}

const isOwnerSaved = (item: AgentJournalRenderItem): boolean =>
  item.body.kind === 'automation-saved' && item.body.resultsTo === 'owner'

export function projectOwnerResultsItem(
  item: AgentJournalRenderItem,
  ctx: OwnerResultsReader
): AgentJournalRenderItem {
  if (readsOwnerResultsTo(ctx) || !isOwnerSaved(item) || item.body.kind !== 'automation-saved') {
    return item
  }
  return { ...item, body: { ...item.body, resultsTo: { ...PROJECTED_OWNER_RESULTS_TO } } }
}

function projectItems(items: AgentJournalRenderItem[]): AgentJournalRenderItem[] {
  return items.some(isOwnerSaved)
    ? items.map((item) =>
        item.body.kind === 'automation-saved' && item.body.resultsTo === 'owner'
          ? { ...item, body: { ...item.body, resultsTo: { ...PROJECTED_OWNER_RESULTS_TO } } }
          : item
      )
    : items
}

function projectPage(page: AgentSessionHistoryPage): AgentSessionHistoryPage {
  const items = projectItems(page.items)
  return items === page.items ? page : { ...page, items }
}

export function projectOwnerResultsHistory(
  result: AgentSessionHistoryResult,
  ctx: OwnerResultsReader
): AgentSessionHistoryResult {
  if (readsOwnerResultsTo(ctx)) {
    return result
  }
  const page = projectPage(result.page)
  return page === result.page ? result : { ...result, page }
}

export function projectOwnerResultsAttach(
  result: AgentSessionMutationResult<AgentSessionAttachResult>,
  ctx: OwnerResultsReader
): AgentSessionMutationResult<AgentSessionAttachResult> {
  if (!result.ok || readsOwnerResultsTo(ctx)) {
    return result
  }
  const page = projectPage(result.value.page)
  return page === result.value.page ? result : { ...result, value: { ...result.value, page } }
}

export function projectOwnerResultsEvent(
  event: AgentSessionSubscribeEvent,
  ctx: OwnerResultsReader
): AgentSessionSubscribeEvent {
  if (readsOwnerResultsTo(ctx)) {
    return event
  }
  if (event.type === 'batch') {
    const items = projectItems(event.batch.items)
    return items === event.batch.items ? event : { ...event, batch: { ...event.batch, items } }
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    const page = projectPage(event.page)
    return page === event.page ? event : { ...event, page }
  }
  return event
}
