import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorMessageAsker } from '#shared/connector-message-asker'

/** Everyone who asked messages another message carries, their own carries included; null for one
 *  Orca can't name. Empty when all are the owner's own. */
export function carriedMessageAskers(
  bodies: readonly AgentJournalMessageItem[]
): (ConnectorMessageAsker | null)[] {
  return oncePerSender(
    bodies.flatMap((body) => [
      ...(body.asker ? [body.asker] : sentByUnnamedPerson(body) ? [null] : []),
      ...(body.carriedAskers ?? [])
    ])
  )
}

/** A connector's sender it didn't name, or a paired device that is not the owner's own. */
function sentByUnnamedPerson({ origin, memorySource, typedBy }: AgentJournalMessageItem): boolean {
  return (
    !memorySource && (origin === 'connector' || (typedBy?.by === 'device' && typedBy.own !== true))
  )
}

// A chain of failed starts carries its askers again each time; one stamp per sender keeps it linear.
function oncePerSender(
  askers: readonly (ConnectorMessageAsker | null)[]
): (ConnectorMessageAsker | null)[] {
  const seen = new Set<string>()
  return askers.filter((asker) => {
    // The authority key bot-acts-for's distinctAskers reads: another app is never a role.
    const key = asker ? `${asker.source}:${asker.userId}:${asker.app ? 'app' : asker.role}` : ''
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}
