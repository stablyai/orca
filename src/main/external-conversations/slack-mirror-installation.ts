import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { SlackMirror, type SlackMirrorDeps } from './slack-mirror'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { externalConversationLinkForStorage } from './external-conversation-link-parser'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { findLinksForSession } from './external-conversation-links'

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
      const botId = link.bot?.botId
      if (scope?.type === 'folder' && botId && store.writeSlackMirror) {
        const folderId = scope.folderWorkspaceId
        const saved = await store.writeSlackMirror(folderId, () => {
          // A queued profile save may have captured newer link state before this operation ran.
          const current = findLinksForSession(store, link.sessionId).find(
            (entry) =>
              entry.workspace.worktreeId === workspace.worktreeId &&
              entry.workspace.sshHostId === workspace.sshHostId &&
              entry.link.source === 'slack' &&
              entry.link.externalId === link.externalId &&
              entry.link.bot?.botId === botId
          )
          const stored = current && externalConversationLinkForStorage(current.link)
          const postKey = agentJournalSubmissionKey(cloudId)
          const post = stored?.mirrorPosts?.[postKey]
          if (!post || post.deletePending) {
            throw new Error('Slack post changed before saving its mirror')
          }
          return {
            folderId,
            externalId: link.externalId,
            botId,
            sessionId: link.sessionId,
            firstKey: agentJournalSubmissionKey(post.firstAdmittedAs ?? cloudId),
            previousKey: agentJournalSubmissionKey(previousCloudId),
            payload: JSON.stringify({ link: stored, postKey })
          }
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
