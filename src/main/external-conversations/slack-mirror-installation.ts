import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { SlackMirror, type SlackMirrorDeps } from './slack-mirror'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { externalConversationLinkForStorage } from './external-conversation-link-parser'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'

type SlackMirrorStore = SlackMirrorDeps['store'] & {
  flushPendingOrThrowAsync?: RuntimeStore['flushPendingOrThrowAsync']
  writeSlackMirror?: RuntimeStore['writeSlackMirror']
}

export function createSlackMirror(
  store: SlackMirrorStore,
  deps: Omit<SlackMirrorDeps, 'store' | 'readMessage' | 'readmittedIds' | 'flush'>
): SlackMirror {
  const journal = (sessionId: string) => getStructuredAgentSessionHost()?.journalReads(sessionId)
  return new SlackMirror({
    ...deps,
    store,
    readMessage: async (sessionId, clientMessageId) => {
      // The old submission can leave the transcript while still owning the Slack post.
      const reads = await journal(sessionId)
      return (await reads?.submissionBody(clientMessageId)) ?? null
    },
    readmittedIds: async (sessionId, clientMessageIds) => {
      const reads = await journal(sessionId)
      return (await reads?.input({ kind: 'readmitted-ids', clientMessageIds }))?.admissions ?? []
    },
    flush: async ({ workspace, link }, previousCloudId, cloudId) => {
      const scope = parseWorkspaceKey(workspace.worktreeId)
      if (scope?.type === 'folder' && link.bot && store.writeSlackMirror) {
        const stored = externalConversationLinkForStorage(link)
        const postKey = agentJournalSubmissionKey(cloudId)
        const firstKey = agentJournalSubmissionKey(
          stored.mirrorPosts?.[postKey]?.firstAdmittedAs ?? cloudId
        )
        const saved = await store.writeSlackMirror({
          folderId: scope.folderWorkspaceId,
          externalId: link.externalId,
          botId: link.bot.botId,
          sessionId: link.sessionId,
          firstKey,
          previousKey: agentJournalSubmissionKey(previousCloudId),
          payload: JSON.stringify({ link: stored, postKey })
        })
        if (saved) {
          return
        }
      }
      await store.flushPendingOrThrowAsync?.({
        drainToStableGeneration: false,
        trackedOnly: true,
        profileOnly: true
      })
    }
  })
}
