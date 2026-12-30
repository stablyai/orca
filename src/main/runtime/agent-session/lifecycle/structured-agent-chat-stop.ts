import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Stop every running chat child for this agent, rejecting unless all are proven gone; chats remain and next send restarts them. */
export async function stopStructuredAgentChats(agent: string, label: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const ids = host.loadedSessionIds().filter((id) => host.reads.sessionAgent(id) === agent)
  if (await stopStructuredChats(host, ids)) {
    throw new Error(`Not every ${label} chat on this host could be stopped. Try again.`)
  }
}

export async function stopStructuredChats(
  host: StructuredAgentSessionHost,
  ids: string[],
  admit?: (id: string) => boolean
): Promise<string | undefined> {
  // Every close settles before the caller's fence releases, even when one rejects.
  const closes = await Promise.allSettled(
    ids.map((id) =>
      host.close(id, 'evict', {
        evictedBy: 'managed-agent-stop',
        admit: admit && (() => admit(id))
      })
    )
  )
  const loaded = new Set(host.loadedSessionIds())
  return ids.find(
    (id, i) => closes[i]?.status === 'rejected' || (loaded.has(id) && (!admit || admit(id)))
  )
}
