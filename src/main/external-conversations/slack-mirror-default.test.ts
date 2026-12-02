import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { SlackMirrorStatus } from '../../shared/connectors/connector-slack-mirror-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { readLinks, type ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import { SlackMirror } from './slack-mirror'
import type * as SlackMirrorCloud from './slack-mirror-cloud'
import type { ConversationTurnEnd } from './slack-mirror-held'

let statusRead: Promise<SlackMirrorStatus | null> = Promise.resolve(null)
const posted = vi.fn()
vi.mock('./slack-mirror-cloud', async (original) => ({
  ...(await original<typeof SlackMirrorCloud>()),
  mirroringCloud: () => ({}),
  readSlackMirrorStatus: () => statusRead,
  postSlackMirrorMessage: (...args: unknown[]) => posted(...args)
}))

const WORKTREE = 'repo-1::/w'
const workspace = { worktreeId: WORKTREE, sshHostId: null }
const THREAD = 'T1:C1:1700000000.000100:UBOT'
const DM = 'T1:D1:D1:UBOT'

function mirrorWith(
  links: ExternalConversationLink[],
  botSetting?: boolean
): {
  mirror: SlackMirror
  store: ExternalConversationLinkStore
  emitted: ConversationTurnEnd[]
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
  const emitted: ConversationTurnEnd[] = []
  const mirror = new SlackMirror({
    store,
    cloud: () => null,
    orcaName: () => '',
    botSetting: () => botSetting,
    readMessage: async () => null,
    emitTurnEnd: (event) => {
      emitted.push(event)
      return true
    },
    signal: new AbortController().signal
  })
  return { mirror, store, emitted, link: () => readLinks(store, workspace).at(-1)! }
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

function asker(
  role: 'owner' | 'member',
  kind: ConnectorAsker['place']['kind'],
  channelId = 'C1'
): ConnectorAsker {
  return {
    userId: 'U1',
    name: 'Sam',
    role,
    place: { kind, id: channelId },
    text: 'hi',
    context: []
  }
}

function opened(
  externalId: string,
  who: ConnectorAsker,
  extra?: Partial<ExternalConversationLink>,
  botSetting?: boolean
) {
  const { mirror, link: read } = mirrorWith([link(externalId, extra)], botSetting)
  mirror.opened({ workspace, link: read() }, who, true)
  return read()
}

it('posts a new thread chat back to the thread for whoever can ask, owner or member', () => {
  expect(opened(THREAD, asker('member', 'channel')).mirror).toBe(true)
  expect(opened(THREAD, asker('member', 'public_channel')).mirror).toBe(true)
  expect(opened(THREAD, asker('owner', 'channel')).mirror).toBe(true)
})

it("keeps every new chat in Orca when the agent's own setting is off", () => {
  expect(opened(THREAD, asker('member', 'channel'), undefined, false).mirror).toBe(false)
  expect(opened(THREAD, asker('owner', 'channel'), undefined, false).mirror).toBe(false)
})

it('keeps member DMs and group DMs in Orca, and the owner DM posting', () => {
  expect(opened(DM, asker('member', 'direct_message', 'D1')).mirror).toBe(false)
  expect(opened(DM, asker('owner', 'direct_message', 'D1')).mirror).toBe(true)
  // A D channel the cloud could only name 'channel' is still a DM.
  const fallback = opened('T1:D1:1700000000.000100:UBOT', asker('member', 'channel', 'D1'))
  expect(fallback).toMatchObject({ mirror: false, opener: { dm: true } })
  const groupThread = 'T1:G1:1700000000.000100:UBOT'
  expect(opened(groupThread, asker('member', 'group_message', 'G1')).mirror).toBe(false)
  expect(opened(groupThread, asker('member', 'channel', 'G1')).mirror).toBe(false)
  expect(opened(THREAD, asker('member', 'group_message')).mirror).toBe(false)
})

it('leaves an existing chat on the mode it saved', () => {
  const saved = { opener: { role: 'member' as const }, mirror: false }
  expect(opened(THREAD, asker('member', 'channel'), saved).mirror).toBe(false)
  const chosen = { mirror: false, mirrorChosen: true as const }
  expect(opened(THREAD, asker('member', 'channel'), chosen).mirror).toBe(false)
  const { mirror, link: read } = mirrorWith([link(THREAD)])
  mirror.opened({ workspace, link: read() }, asker('member', 'channel'), false)
  expect(read().mirror).toBeUndefined()
})

it("gives a DM leaving the agent's Chat for its own chat the DM default", () => {
  for (const [role, on] of [
    ['member', false],
    ['owner', true]
  ] as const) {
    const homeChat = link(DM, { bot: { kind: 'bot-chat', botId: 'b1' } })
    const { mirror, store, link: read } = mirrorWith([homeChat])
    const seam = new ExternalConversationSeam({
      store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: linkChat never reads receipts.
      receipts: {} as never,
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      onWorkspaceRemoved: () => () => {},
      slackMirror: () => mirror
    })
    const chat = { worktreeId: WORKTREE, sessionId: 's2', agent: 'claude' as const }
    seam.linkChat(
      { source: 'slack', externalId: DM },
      { ...chat, bot: { kind: 'bot', botId: 'b1' } },
      'hi',
      asker(role, 'direct_message', 'D1')
    )
    expect(read()).toMatchObject({ sessionId: 's2', mirror: on, opener: { dm: true } })
    seam.dispose('connectors_disabled')
  }
})

function turnEnd(): ConversationTurnEnd {
  return {
    kind: 'turn-ended',
    conversation: { source: 'slack', externalId: THREAD },
    worktreeId: WORKTREE,
    paneKey: 'native-chat:s1',
    turnId: 1,
    stopReason: null,
    at: 1,
    mirror: true,
    lastAssistantMessage: 'done'
  }
}

function typeInOrca(mirror: SlackMirror): void {
  mirror.admitted({
    sessionId: 's1',
    workspaceId: WORKTREE,
    clientMessageId: 'm1',
    joinsRunningTurn: false,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'follow-up' }] }
  })
}

// The turn can end before the thread is read, release its reply before or after, or end after.
it("keeps a default-on Slack Connect thread's message and its reply in Orca", async () => {
  const defaultOn = { opener: { role: 'member' as const }, mirror: true }
  for (const order of ['ends-after', 'releases-before', 'releases-after'] as const) {
    let answer: (status: SlackMirrorStatus) => void = () => {}
    statusRead = new Promise((resolve) => (answer = resolve))
    const { mirror, emitted, link: read } = mirrorWith([link(THREAD, defaultOn)])
    typeInOrca(mirror)
    const turn = order === 'ends-after' ? null : mirror.turnEnded('s1')
    if (order === 'releases-before') {
      turn?.release(turnEnd())
    }
    answer({ external: true, customize: true })
    await vi.waitFor(() => expect(read().mirrorExternal).toBe(true))
    await Promise.resolve()
    if (order === 'releases-after') {
      turn?.release(turnEnd())
    }
    if (order === 'ends-after') {
      expect(mirror.turnEnded('s1')).toBeNull()
    }
    expect(posted).not.toHaveBeenCalled()
    expect(emitted).toEqual([])
    expect(read().mirrorHeld).toBeUndefined()
    expect(read().mirrorPosts ?? {}).toEqual({})
  }
})
