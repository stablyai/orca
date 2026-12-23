import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { BotChatOrigin } from '../../shared/bots/bot-chat-tree'
import {
  CONNECTOR_SOURCE_NAMES,
  type ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'

export type BotChatOriginEntry = { origin: BotChatOrigin; label?: string; title?: string }

export function collectBotChatOrigins(
  automationById: ReadonlyMap<string, Automation>,
  runs: readonly AutomationRun[],
  links: readonly ExternalConversationLink[],
  rootOf: (sessionId: string) => string
): Map<string, BotChatOriginEntry> {
  const originBySessionId = new Map<string, BotChatOriginEntry>()
  for (const run of runs) {
    const automation = automationById.get(run.automationId)
    if (run.chatSessionId && automation) {
      originBySessionId.set(rootOf(run.chatSessionId), {
        origin: 'automation',
        label: automation.name,
        title: automation.name
      })
    }
  }
  for (const link of links) {
    const origin: BotChatOrigin = Object.hasOwn(CONNECTOR_SOURCE_NAMES, link.source)
      ? link.source
      : 'side'
    originBySessionId.set(rootOf(link.sessionId), {
      origin,
      ...(link.place ? { label: link.place } : {}),
      ...(link.title ? { title: link.title } : {})
    })
  }
  return originBySessionId
}
