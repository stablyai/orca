// Trace a dispatched worker session back to the bot chat that started it, across nested workers.
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

type DispatchOwnerRow = {
  creator_orca_session_id: string | null
  creator_dispatch_id?: string | null
  assignee_orca_session_id?: string | null
}

export type BotSessionOwnerSource = {
  dispatchForSession: (sessionId: string) => DispatchOwnerRow | undefined
  dispatchById: (dispatchId: string) => DispatchOwnerRow | undefined
  record: (sessionId: string) => { location: { workspaceId: string } } | null
  bots: () => readonly { id: string; folderWorkspaceId: string }[]
}

const MAX_OWNER_HOPS = 8

export function botIdOfWorkerSession(
  source: BotSessionOwnerSource,
  sessionId: string
): string | null {
  const bots = new Map<string, string>(
    source.bots().map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.id])
  )
  let current = sessionId
  const seen = new Set<string>()
  for (let hop = 0; hop < MAX_OWNER_HOPS && !seen.has(current); hop += 1) {
    seen.add(current)
    const dispatch = source.dispatchForSession(current)
    if (!dispatch) {
      return null
    }
    const creatorSession = dispatch.creator_orca_session_id
    if (creatorSession) {
      const creator = source.record(creatorSession)
      const bot = creator ? bots.get(creator.location.workspaceId) : undefined
      if (bot) {
        return bot
      }
      if (creatorSession === current) {
        return null
      }
      current = creatorSession
      continue
    }
    const creatorDispatchId = dispatch.creator_dispatch_id
    const creatorDispatch = creatorDispatchId ? source.dispatchById(creatorDispatchId) : undefined
    const assignee = creatorDispatch?.assignee_orca_session_id
    if (!assignee) {
      return null
    }
    current = assignee
  }
  return null
}
