import { expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type * as ConnectorLinks from '../../shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  admit,
  asked,
  installReplyMatrix,
  openJournal
} from './connector-reply-matrix.test-fixture'
import { writeChatLink } from './external-conversation-link-writes'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { conversationReplyFill } from './external-conversation-reply-fill'

vi.mock('../../shared/connectors/external-conversation-link', async (original) => ({
  ...(await original<typeof ConnectorLinks>()),
  isLocalConnectorSource: (source: string) => source === 'linear'
}))

installReplyMatrix()

it('persists local opener identity and delivers the addressed words of a legacy owner DM reply', async () => {
  let folder: { id: string; externalConversations: ExternalConversationLink[] } = {
    id: 'home',
    externalConversations: []
  }
  const store: ExternalConversationLinkStore = {
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: () => folder,
    updateFolderWorkspace: (_, updates) => {
      folder = { ...folder, ...updates }
    }
  }
  const conversation = { source: 'linear', externalId: 'owner-dm' } as const
  const asker: ConnectorAsker = {
    role: 'owner',
    userId: 'owner',
    place: { kind: 'direct_message', id: 'dm' },
    text: 'Request',
    context: []
  }
  writeChatLink(
    store,
    conversation,
    {
      worktreeId: folderWorkspaceKey('home'),
      sessionId: 'chat-1',
      agent: 'claude',
      bot: { kind: 'bot', botId: 'bot' }
    },
    asker.text,
    asker
  )
  expect(findLink(store, conversation)?.link.opener).toEqual({ role: 'owner', dm: true })

  const { db, journal } = openJournal()
  const stamp = { account: 'local', deliveryId: 'delivery', conversation }
  admit(db, 'message', { ...asked('delivery'), connectorDelivery: stamp })
  db.prepare('UPDATE journal_connector_replies SET quiet_rule = NULL').run()
  await conversationReplyFill(
    () => journal,
    () => {},
    undefined,
    undefined,
    undefined,
    store
  )({
    sessionId: 'chat-1',
    turnItemId: 'turn',
    stamps: [{ ...stamp, ownerAsked: true }],
    outcome: 'success',
    prose: 'The fix is in.\n\nNO_REPLY',
    bot: true,
    links: []
  })
  expect(await journal.read('chat-1')).toMatchObject([
    { fill: { outcome: 'answered', prose: 'The fix is in.' } }
  ])
})
