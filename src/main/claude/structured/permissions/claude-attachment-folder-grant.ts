import { join } from 'node:path'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeTakesFlagSettings } from '../launch/claude-structured-options'

/** Before an input goes to Claude, makes the upload folders this chat claims its working folders,
 *  never the store root: in dontAsk mode Claude refuses any other file without asking Orca. */
export function grantClaudeAttachmentFolders(
  session: Pick<ClaudeSession, 'attachmentGrant' | 'cliFlag' | 'flagSettingsControl'> & {
    connection: Pick<ClaudeSession['connection'], 'applyFlagSettings' | 'closed'>
  },
  input: {
    sessionId: string
    timeoutMs?: number
    logger?: StructuredAgentSessionLogger
  }
): Promise<unknown> {
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    return Promise.resolve()
  }
  const next = (session.attachmentGrant ?? Promise.resolve(null)).then(async (granted) => {
    let claimed = granted
    try {
      claimed = new Set(await store.claimedUploads(input.sessionId))
      const added = [...claimed].some((uploadId) => !granted?.has(uploadId))
      if (added && (await claudeTakesFlagSettings(session)) && !session.connection.closed) {
        await session.connection.applyFlagSettings(
          {
            permissions: {
              // Each write replaces the one before, so it carries every folder.
              additionalDirectories: [...claimed].map((uploadId) => join(store.rootDir, uploadId))
            }
          },
          { timeoutMs: input.timeoutMs }
        )
      }
    } catch (error) {
      neverThrowingStructuredAgentSessionLogger(
        input.logger ?? createStructuredAgentSessionLogger()
      ).warn('granting Claude the chat attachments failed', {
        scope: 'claude-attachment-grant',
        sessionId: input.sessionId,
        error
      })
    }
    // A refused write counts as sent, so only a new upload tries again.
    return claimed
  })
  session.attachmentGrant = next
  return next
}
