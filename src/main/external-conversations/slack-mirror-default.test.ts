import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { SlackMirror } from './slack-mirror'

const WORKTREE = 'repo-1::/w'
const workspace = { worktreeId: WORKTREE, sshHostId: null }
const TS = '1700000000.000100'

function mirrorWith(
  links: ExternalConversationLink[],
  botSetting?: boolean
): { mirror: SlackMirror; link: () => ExternalConversationLink } {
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
    botSetting: () => botSetting,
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

type Kind = ConnectorAsker['place']['kind']

/** The mode a new chat starts in, for a person of `role` writing from a `kind` place in `channelId`. */
function startsOn(
  role: 'owner' | 'member',
  kind: Kind,
  channelId: string,
  options: { botSetting?: boolean; dmRoot?: boolean } = {}
): boolean | undefined {
  const externalId = `T1:${channelId}:${options.dmRoot ? channelId : TS}:UBOT`
  const { mirror, link: read } = mirrorWith([link(externalId)], options.botSetting)
  const asker: ConnectorAsker = {
    userId: 'U1',
    role,
    place: { kind, id: channelId },
    text: 'hi',
    context: []
  }
  mirror.opened({ workspace, link: read() }, asker, true)
  return read().mirror
}

const CASES: { name: string; kind: Kind; channelId: string; dmRoot?: boolean; member: boolean }[] =
  [
    { name: 'channel thread', kind: 'public_channel', channelId: 'C1', member: true },
    { name: 'private channel thread', kind: 'private_channel', channelId: 'C1', member: true },
    {
      name: 'legacy G private channel thread',
      kind: 'private_channel',
      channelId: 'G1',
      member: true
    },
    { name: '1:1 DM', kind: 'direct_message', channelId: 'D1', dmRoot: true, member: false },
    { name: '1:1 DM named channel', kind: 'channel', channelId: 'D1', member: false },
    // An app_mention carries no channel type, so the cloud names such a place 'channel'.
    {
      name: 'legacy G channel thread of unknown kind',
      kind: 'channel',
      channelId: 'G1',
      member: true
    },
    { name: 'group DM thread', kind: 'group_message', channelId: 'G1', member: false },
    {
      name: 'group DM thread in a C channel',
      kind: 'group_message',
      channelId: 'C1',
      member: false
    }
  ]

it.each(CASES)('starts a $name chat as its default says', ({ kind, channelId, dmRoot, member }) => {
  expect(startsOn('member', kind, channelId, { dmRoot })).toBe(member)
  // The owner's default is unchanged: on wherever they begin.
  expect(startsOn('owner', kind, channelId, { dmRoot })).toBe(true)
  // The agent's own setting off wins for everyone.
  expect(startsOn('member', kind, channelId, { dmRoot, botSetting: false })).toBe(false)
  expect(startsOn('owner', kind, channelId, { dmRoot, botSetting: false })).toBe(false)
})

it('leaves an existing chat on the mode it saved', () => {
  const thread = `T1:C1:${TS}:UBOT`
  const member: ConnectorAsker = {
    userId: 'U1',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    text: 'hi',
    context: []
  }
  const saved = mirrorWith([link(thread, { opener: { role: 'member' }, mirror: false })])
  saved.mirror.opened({ workspace, link: saved.link() }, member, true)
  expect(saved.link().mirror).toBe(false)
  // A chat from before the switch existed, linked again: it stays as it was.
  const older = mirrorWith([link(thread)])
  older.mirror.opened({ workspace, link: older.link() }, member, false)
  expect(older.link().mirror).toBeUndefined()
})
