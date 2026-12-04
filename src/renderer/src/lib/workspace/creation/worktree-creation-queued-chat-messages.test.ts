import { describe, expect, it } from 'vitest'
import {
  holdNativeChatStagedInput,
  reconcileNativeChatStagedDraft,
  stageNativeChatDraftFile
} from '@/components/native-chat/drafts/native-chat-draft-attachment-staging'
import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import {
  holdBrowserAttachmentFiles,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'
import { pendingCreationChatDraftScopeKey } from './pending-worktree-creation'
import { capturePendingCreationQueuedChatMessages } from './worktree-creation-queued-chat-messages'

describe('capturePendingCreationQueuedChatMessages', () => {
  it('keeps a queued message’s files for Retry when the chat did not open', () => {
    const scope = pendingCreationChatDraftScopeKey('creation-retry')
    const [token] = holdBrowserAttachmentFiles([new File(['png'], 'shot.png')])
    stageNativeChatDraftFile(scope, token)
    const sent = { text: 'look', attachments: [{ path: token }] }
    holdNativeChatStagedInput(scope, sent, { keepEarlier: true })
    // The composer clears after the send; only the held message keeps the file now.
    reconcileNativeChatStagedDraft(scope, { text: '', images: [] })
    const queued = capturePendingCreationQueuedChatMessages(scope, {
      queuedChatMessages: [{ id: 'q1', text: 'look', attachments: [{ id: 'a1', path: token }] }]
    })

    queued.deliverToTab(null, undefined)

    expect(readBrowserAttachmentFile(token)?.name).toBe('shot.png')
  })

  it('returns unsent queued messages to the chat’s draft when its tab closes', async () => {
    const queued = capturePendingCreationQueuedChatMessages(
      pendingCreationChatDraftScopeKey('creation-close'),
      { queuedChatMessages: [{ id: 'q1', text: 'and then the tests' }] }
    )

    await queued.deliver({
      sessionId: 'session-closed',
      target: { kind: 'local' },
      firstMessage: Promise.resolve(true),
      isLive: () => false
    })

    expect(
      readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey('session-closed')).text
    ).toBe('and then the tests')
  })
})
