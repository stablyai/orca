import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { SlackMirror } from './slack-mirror'

const WORKTREE = 'repo-1::/w'
const workspace = { worktreeId: WORKTREE, sshHostId: null }
const THREAD = 'T1:C1:1700000000.000100:UBOT'
const DM = 'T1:D1:D1:UBOT'

function mirrorWith(links: ExternalConversationLink[]): {
  mirror: SlackMirror
  link: () => ExternalConversationLink
} {
  let record: { externalConversations?: unknown; hostId: typeof LOCAL_EXECUTION_HOST_ID } = {
    externalConversations: links,
    hostId: LOCAL_EXECUTION_HOST_ID
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === WORKTREE ? record : undefined),
    setWorktreeMeta: (_target, updates) => {
      record = { ...record, ...updates }
    },
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ [WORKTREE]: record })
  }
  const mirror = new SlackMirror({
    store,
    cloud: () => null,
    orcaName: () => '',
    botSetting: () => undefined,
    readMessage: async () => null,
    emitTurnEnd: () => true,
    signal: new AbortController().signal
  })
  return { mirror, link: () => readLinks(store, workspace)[0]! }
}

function link(
  externalId: string,
  extra: Partial<ExternalConversationLink> = {}
): ExternalConversationLink {
  return {
    source: 'slack',
    externalId,
    sessionId: 's1',
    agent: 'claude',
    paneKey: 'native-chat:s1',
    bot: { kind: 'bot', botId: 'b1' },
    createdAt: 1,
    ...extra
  }
}

function asker(role: 'owner' | 'member', kind: 'channel' | 'direct_message'): ConnectorAsker {
  return { userId: 'U1', name: 'Sam', role, place: { kind, id: 'C1' }, text: 'hi', context: [] }
}

function opened(
  externalId: string,
  who: ConnectorAsker,
  extra?: Partial<ExternalConversationLink>
) {
  const { mirror, link: read } = mirrorWith([link(externalId, extra)])
  mirror.opened({ workspace, link: read() }, who, true)
  return read()
}

it('posts a new thread chat back to the thread for whoever can ask, owner or member', () => {
  expect(opened(THREAD, asker('member', 'channel')).mirror).toBe(true)
  expect(opened(THREAD, asker('owner', 'channel')).mirror).toBe(true)
})

it('keeps a member DM chat in Orca and the owner DM posting', () => {
  expect(opened(DM, asker('member', 'direct_message')).mirror).toBe(false)
  expect(opened(DM, asker('owner', 'direct_message')).mirror).toBe(true)
})

it('leaves an existing chat on the mode it saved', () => {
  const saved = { opener: { role: 'member' as const }, mirror: false }
  expect(opened(THREAD, asker('member', 'channel'), saved).mirror).toBe(false)
  const { mirror, link: read } = mirrorWith([link(THREAD)])
  mirror.opened({ workspace, link: read() }, asker('member', 'channel'), false)
  expect(read().mirror).toBeUndefined()
})
