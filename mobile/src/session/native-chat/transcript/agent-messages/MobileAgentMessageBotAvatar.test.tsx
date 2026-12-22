// @vitest-environment happy-dom
import { QueryClient } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import type { AgentSenderPublication } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-associations'
import { folderWorkspaceKey } from '../../../../../../src/shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../../../src/shared/bots/bot.test-fixture'
import { phoneBotSchema, type PhoneBot } from '../../../../bots/host-bots-operations'
import * as hostBotStore from '../../../../bots/host-bot-store'
import { TRANSCRIPT_GLYPH_SLOT } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import { createMobileAgentSenderStore } from './mobile-agent-sender-store'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'

const subscriptions = () => vi.mocked(hostBotStore.subscribeHostBots).mock.calls.length
let botAvatarRenders = 0
const mounted: ReactTestRenderer[] = []

vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  // Like the drawer, its content draws only while it shows.
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? children : null
}))
vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null }
}))
vi.mock('../message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: () => null
}))
vi.mock('../../../../components/code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: () => null
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => true
}))
vi.mock('../../../../bots/MobileBotAvatar', () => ({
  MobileBotAvatar: (props: Record<string, unknown>) => {
    botAvatarRenders++
    return createElement('View', { testID: 'mock-bot-avatar', ...props })
  }
}))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: (props: { agentId: string; size?: number }) =>
    createElement('mock-agent-icon', { testID: 'mock-agent-icon', ...props })
}))

const SESSION_HOME = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const SESSION_SIDE = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')

const makeBot = (
  id: string,
  name: string,
  avatar: string | null,
  extra?: Partial<{ avatarColor: string; chatSessionId: string | null }>
): PhoneBot =>
  phoneBotSchema.parse({
    ...makeTestBot({ id, name, avatar, folderWorkspaceId: `ws-${id}` }),
    google: false,
    ...extra
  })

const sessionSender = (
  sessionId: typeof SESSION_HOME,
  name: string,
  extra?: Partial<AgentMessageSender>
): AgentMessageSender => ({
  party: {
    address: `orca_session_id:${sessionId}`,
    terminalHandle: null,
    orcaSessionId: sessionId
  },
  name,
  agent: 'claude',
  ...extra
})

function renderCard(
  source: ReturnType<typeof createMobileAgentMessageSource>,
  sender: AgentMessageSender,
  folded = false
): ReactTestRenderer {
  const base = workerMailFixture(folded ? 2 : 1, sender.party.address)
  const from = { ...base.from, senders: [sender] }
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(
      <MobileAgentMessageContext.Provider value={source}>
        <MobileNativeChatAgentMessageCard
          message={{ ...base, from }}
          from={from}
          fontScale={1}
          attachments={null}
        />
      </MobileAgentMessageContext.Provider>
    )
  })
  mounted.push(tree)
  return tree
}

function publish(
  store: ReturnType<typeof createMobileAgentSenderStore>,
  host: string,
  worktree: string,
  rows: Partial<AgentSenderPublication>
) {
  store.applySessionTabsResult(host, {
    worktree,
    agentSenderAssociations: {
      revision: { epoch: 'test', revision: 1 },
      principals: [],
      attachments: [],
      associations: [],
      ...rows
    }
  })
}
const chat = (sessionId: string, worktreeId: string) => ({
  identity: `orca_session_id:${sessionId}`,
  paneKey: `chat:${sessionId}`,
  worktreeId,
  sessionId
})
const makeSource = (
  hostKey: string,
  wt = 'folder:ws-cos',
  store = createMobileAgentSenderStore()
) => createMobileAgentMessageSource(hostKey, wt, store)
const publishBots = (hostKey: string, bots: PhoneBot[]) =>
  hostBotStore.publishHostBots(hostKey, { bots, hideBotCreated: false })
const avatarProps = (tree: ReactTestRenderer) =>
  tree.root.findByProps({ testID: 'mock-bot-avatar' }).props
const agentIcons = (tree: ReactTestRenderer) =>
  tree.root.findAllByProps({ testID: 'mock-agent-icon' })

beforeEach(() => {
  vi.spyOn(hostBotStore, 'subscribeHostBots')
  botAvatarRenders = 0
})
afterEach(() => {
  vi.restoreAllMocks()
  act(() => mounted.splice(0).forEach((tree) => tree.unmount()))
})

describe('MobileAgentMessageBotAvatar', () => {
  it('resolves same-host Home Chat, side-chat unique name, and duplicate-name fail-closed', () => {
    const hostKey = 'paired-same\nlocal'
    const uxAvatar = { kind: 'mascot', id: 'B1', color: '#3b82f6' }
    publishBots(hostKey, [
      makeBot('ux', 'Design Helper', 'mascot:B1', {
        avatarColor: '#3b82f6',
        chatSessionId: SESSION_HOME
      }),
      makeBot('dup-a', 'Helper', 'mascot:E1'),
      makeBot('dup-b', 'Helper', 'mascot:F1')
    ])
    const source = makeSource(hostKey)
    const homeSender = sessionSender(SESSION_HOME, 'Renamed', { bot: true })
    const single = renderCard(source, homeSender)
    const folded = renderCard(source, homeSender, true)
    expect(agentIcons(single)).toHaveLength(0)
    expect(avatarProps(single)).toMatchObject({
      avatar: uxAvatar,
      size: TRANSCRIPT_GLYPH_SLOT
    })
    expect(agentIcons(folded)).toHaveLength(0)
    expect(avatarProps(folded)).toMatchObject({ avatar: uxAvatar, size: 16 })

    const sideTree = renderCard(source, sessionSender(SESSION_SIDE, 'Design Helper', { bot: true }))
    expect(avatarProps(sideTree).avatar).toEqual(uxAvatar)

    const dupTree = renderCard(source, sessionSender(SESSION_SIDE, 'Helper', { bot: true }))
    expect(agentIcons(dupTree)).toHaveLength(0)
    expect(avatarProps(dupTree).avatar).toEqual({ kind: 'text', text: 'H' })
  })

  it('keeps a carried mark when a peer label spells a live local chat', () => {
    const host = 'peer'
    const store = createMobileAgentSenderStore()
    const home = folderWorkspaceKey('ws-local')
    publish(store, host, home, { associations: [chat(SESSION_SIDE, home)] })
    publishBots(host, [makeBot('local', 'Reviewer', 'mascot:G1')])
    const source = makeSource(host, home, store)
    const local = sessionSender(SESSION_SIDE, 'Reviewer')
    const peer = {
      ...local,
      party: { ...local.party, orcaSessionId: null },
      bot: true,
      botAvatar: 'mascot:A1'
    } as const
    for (const value of [peer, { ...peer, teammate: true } as const, { ...peer, host: 'Studio' }]) {
      expect(avatarProps(renderCard(source, value)).avatar).toEqual({ kind: 'mascot', id: 'A1' })
    }
    expect(subscriptions()).toBe(0)
    expect(avatarProps(renderCard(source, local)).avatar.id).toBe('G1')
  })

  it('keeps a terminal in a bot home on its provider mark', () => {
    const host = 'terminal'
    const worktree = folderWorkspaceKey('ws-terminal')
    const store = createMobileAgentSenderStore()
    publishBots(host, [makeBot('terminal', 'Tool', 'mascot:G1')])
    publish(store, host, worktree, {
      associations: [{ identity: 'term', paneKey: 'pane', worktreeId: worktree }]
    })
    const source = makeSource(host, worktree, store)
    const terminal = {
      party: { address: 'term', terminalHandle: 'term', orcaSessionId: null },
      name: 'Tool',
      agent: 'codex'
    } as const
    expect(source.locatedWorktree(terminal)).toEqual(
      expect.objectContaining({ host, worktreeId: null })
    )
    expect(agentIcons(renderCard(source, terminal))[0]?.props.agentId).toBe('codex')
    expect(subscriptions()).toBe(0)
  })

  it('skips re-renders on status ticks and unchanged refreshes, and updates on avatar edits', () => {
    const hostKey = 'paired-perf\nlocal'
    const bot = (avatar: string) =>
      makeBot('perf', 'Planner', avatar, { chatSessionId: SESSION_HOME })
    publishBots(hostKey, [bot('mascot:H1')])
    const tree = renderCard(
      makeSource(hostKey, folderWorkspaceKey('ws-perf')),
      sessionSender(SESSION_HOME, 'Planner', { bot: true })
    )
    expect(botAvatarRenders).toBe(1)
    act(() => {
      hostBotStore.publishHostBotStatuses(hostKey, new Map([['perf', 'working']]))
      hostBotStore.publishHostBotStatuses(hostKey, new Map([['perf', 'active']]))
    })
    expect(botAvatarRenders).toBe(1)
    act(() => publishBots(hostKey, [bot('mascot:H1')]))
    expect(botAvatarRenders).toBe(1)
    act(() => hostBotStore.publishHostBot(hostKey, bot('mascot:I1'), new QueryClient()))
    expect(botAvatarRenders).toBe(2)
    expect(avatarProps(tree).avatar).toEqual({ kind: 'mascot', id: 'I1' })
  })

  it('attaches host-bot subscription when sender associations arrive before bot listing', () => {
    const hostKey = 'paired-located\nlocal'
    const homeWorktree = folderWorkspaceKey('ws-located')
    const senderStore = createMobileAgentSenderStore()
    const tree = renderCard(
      makeSource(hostKey, homeWorktree, senderStore),
      sessionSender(SESSION_SIDE, 'Release Bot')
    )
    expect(agentIcons(tree)[0]?.props.agentId).toBe('claude')
    expect(subscriptions()).toBe(0)
    act(() =>
      publish(senderStore, hostKey, homeWorktree, {
        associations: [chat(SESSION_SIDE, homeWorktree)]
      })
    )
    expect(subscriptions()).toBe(1)
    expect(agentIcons(tree)[0]?.props.agentId).toBe('claude')
    act(() =>
      publishBots(hostKey, [
        makeBot('located', 'Release Bot', 'mascot:J1', { chatSessionId: SESSION_HOME })
      ])
    )
    expect(agentIcons(tree)).toHaveLength(0)
    expect(avatarProps(tree).avatar).toEqual({ kind: 'mascot', id: 'J1' })
  })

  it.each(['folder:ws-shared', 'repo::/work'])(
    'waits for the executing host at %s without reading the source catalog',
    (worktree) => {
      const store = createMobileAgentSenderStore()
      const hostA = `source-${worktree}`
      const hostB = `exec-${worktree}`
      const bot = makeBot('shared', 'Scout', 'upload:v1')
      publishBots(hostA, [bot])
      const sender = sessionSender(SESSION_SIDE, 'Scout', { bot: true, botAvatar: 'mascot:A1' })
      const principal = { peerFingerprint: 'exec', homePeerFingerprint: 'home' }
      publish(store, hostA, worktree, { principals: [principal] })
      publish(store, hostB, worktree, {
        peerFingerprint: 'exec',
        attachments: [{ ...chat(SESSION_SIDE, worktree), homePeerFingerprint: 'home' }]
      })
      const read = vi.spyOn(hostBotStore, 'readHostBotIndex')
      const tree = renderCard(makeSource(hostA, worktree, store), sender)
      expect(avatarProps(tree).avatar).toEqual({ kind: 'mascot', id: 'A1' })
      act(() => publishBots(hostB, [{ ...bot }]))
      expect(avatarProps(tree).avatar).toMatchObject({
        kind: 'upload',
        hostKey: hostB,
        botId: bot.id
      })
      expect(read).not.toHaveBeenCalledWith(hostA)
    }
  )
})
