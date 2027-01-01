import { join } from 'node:path'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { claudeLeftUnanswered } from '../../sdk-transport/claude-agent-sdk-control-requests'
import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeTakesFlagSettings } from '../launch/claude-structured-options'

/** Claude's Bash sandbox denies several paths per working folder, so hundreds stop every command. */
const MAX_WORKING_FOLDERS = 32

/** Claude's allow rule for an absolute folder; it writes `C:\x` as `/c/x`. */
function readRule(folder: string): string {
  const path =
    process.platform === 'win32'
      ? folder
          .replaceAll('\\', '/')
          .replace(/^([a-z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`)
      : folder
  return `Read(/${path}/**)`
}

/** Before an input goes to Claude, lets it read every upload folder this chat claims and work in the
 *  newest, never the store root: in dontAsk mode Claude refuses any other file without asking Orca. */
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
    let nextGranted = granted
    try {
      const claimed = new Set(await store.claimedUploads(input.sessionId))
      const added = [...claimed].some((uploadId) => !granted?.has(uploadId))
      if (!added || !(await claudeTakesFlagSettings(session))) {
        return claimed
      }
      if (session.connection.closed) {
        return granted
      }
      nextGranted = claimed
      const folders = [...claimed].map((uploadId) => join(store.rootDir, uploadId))
      await session.connection.applyFlagSettings(
        {
          // Each write replaces the one before, so it carries every folder.
          permissions: {
            additionalDirectories: folders.slice(0, MAX_WORKING_FOLDERS),
            allow: folders.map(readRule)
          }
        },
        { timeoutMs: input.timeoutMs }
      )
      return claimed
    } catch (error) {
      neverThrowingStructuredAgentSessionLogger(
        input.logger ?? createStructuredAgentSessionLogger()
      ).warn('granting Claude the chat attachments failed', {
        scope: 'claude-attachment-grant',
        sessionId: input.sessionId,
        error
      })
      // Unanswered timeouts/transport failures carry no CLI answer, so the next input must retry.
      return claudeLeftUnanswered(error) ? granted : nextGranted
    }
  })
  session.attachmentGrant = next
  return next
}
