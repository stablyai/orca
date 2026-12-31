import * as z from 'zod'
import type { PersistedHostFamily } from '../query/host-query-persistence'
import type { AgentHistoryRead } from './use-mobile-agent-history-state'

// Several screens of the newest; the read behind them brings the rest.
const STORED_SESSIONS = 100

const storedReadSchema = z.object({
  kind: z.literal('ready'),
  sessions: z.array(
    z.looseObject({
      id: z.string(),
      agent: z.string(),
      sessionId: z.string(),
      title: z.string(),
      modifiedAt: z.string(),
      previewMessages: z.array(z.looseObject({ role: z.string(), text: z.string() }))
    })
  ),
  issues: z.array(z.unknown()),
  scopeFilterPaths: z.array(z.string()),
  activeWorktreePath: z.string().nullable(),
  associationRevision: z.number()
})

// Kept apart from the screen's state so the page's first-paint keys don't pull it into boot.
export const agentHistoryStorage: PersistedHostFamily<AgentHistoryRead> = {
  family: 'aiVault.listSessions',
  persist: {
    version: 1,
    // Whether a computer is too old for history is only ever said from a live read.
    dataSchema: z.custom<AgentHistoryRead>((read) => storedReadSchema.safeParse(read).success),
    // What a scan could not read describes that scan.
    strip: (read) =>
      read.kind === 'ready'
        ? {
            ...read,
            sessions: read.sessions.slice(0, STORED_SESSIONS),
            issues: [],
            // The feed counts from 0, so an earlier launch's rows are always read again.
            associationRevision: -1
          }
        : read
  }
}
