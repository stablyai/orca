import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { makeBotScope, makeRouteBot } from './mobile-session-bot.test-fixture'
import { useMobileSessionBot } from './use-mobile-session-bot'

let mockRouteBot = makeRouteBot()

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('../bots/avatars/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('./use-session-route-request', () => ({ useSessionRouteRequest: () => null }))
vi.mock('../bots/panel/use-route-bot', () => ({ useRouteBot: () => mockRouteBot }))
vi.mock('../worktree/execution-hosts/use-workspace-client', () => ({
  useRouteCapability: () => true
}))
vi.mock('../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'update' })
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback?: string) => fallback ?? _key
}))
vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined,
  workspaceRouteHref: (href: string) => href
}))
vi.mock('../navigation/workspace-route-handoff', () => ({
  useWorkspaceRouteHandoff: () => ({ push: vi.fn(), replace: vi.fn() })
}))
vi.mock('../navigation/route-handoff', () => ({
  useRouteHandoff: () => ({ push: vi.fn(), replace: vi.fn() })
}))
vi.mock('./use-open-mobile-session', () => ({ useOpenMobileSession: () => vi.fn() }))

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount())
  }
  mockRouteBot = makeRouteBot()
})

type BotNewTabActions = ReturnType<typeof useMobileSessionBot>['botNewTabActions']

/** Mounts the bot's home with + open on `client`; `rows()` reads its side chats as drawn now. */
function mountSideChats(client: RpcClient) {
  const seen: { actions: BotNewTabActions } = { actions: null }
  function Harness({ on }: { on: RpcClient }) {
    const scope = makeBotScope({
      worktreeId: 'wt-1',
      handlePanelTap: vi.fn(),
      client: on,
      showCreateTabDrawer: true
    })
    seen.actions = useMobileSessionBot(scope).botNewTabActions
    return null
  }
  let renderer: ReactTestRenderer | null = null
  act(() => {
    renderer = create(createElement(Harness, { on: client }))
  })
  mounted.push(renderer!)
  return {
    rows: () => (seen.actions?.sideChats ?? []).map(({ id, disabled }) => ({ id, disabled })),
    switchTo: (next: RpcClient) =>
      act(() => {
        renderer!.update(createElement(Harness, { on: next }))
      })
  }
}

async function answer(client: FakeRpcClient, index: number, reply: RpcResponse) {
  expect(client.requests[index]?.method).toBe('bots.agentChoices')
  await act(async () => {
    client.requests[index]?.resolve(reply)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** The bot's side chats once the host answers `bots.agentChoices` with `reply`. */
async function sideChatsAfter(reply: RpcResponse) {
  const client = createFakeRpcClient()
  const sheet = mountSideChats(client)
  expect(client.requests).toHaveLength(1)
  await answer(client, 0, reply)
  return sheet.rows()
}

const ok = (result: unknown): RpcResponse => ({ id: 'rpc-1', ok: true, result })
const TAPPABLE = undefined

// What New bot offers there includes agents that would install first; + offers only enabled ones.
const NEW_BOT_AGENTS = ['claude', 'codex', 'antigravity', 'grok', 'copilot', 'kimi', 'goose']

it("lists only the agents the host's + menu offers, the bot's own first and tappable", async () => {
  expect(
    await sideChatsAfter(
      ok({
        agents: NEW_BOT_AGENTS,
        newChatAgents: [
          { agent: 'codex' },
          { agent: 'claude', unavailable: 'check-failed' },
          { agent: 'pi', unavailable: 'too-old' }
        ]
      })
    )
  ).toEqual([
    { id: 'claude', disabled: TAPPABLE },
    { id: 'codex', disabled: TAPPABLE },
    { id: 'pi', disabled: true }
  ])
})

it("reads a teammate's share connection, which is answered the + menu list alone", async () => {
  expect(
    await sideChatsAfter(ok({ newChatAgents: [{ agent: 'codex' }, { agent: 'claude' }] }))
  ).toEqual([
    { id: 'claude', disabled: TAPPABLE },
    { id: 'codex', disabled: TAPPABLE }
  ])
})

it('lists only the agents an older host can start now when it sends no + menu list', async () => {
  expect(
    await sideChatsAfter(
      ok({
        agents: NEW_BOT_AGENTS,
        unavailable: {
          antigravity: 'not-installed',
          grok: 'not-installed',
          copilot: 'not-installed',
          kimi: 'not-installed',
          goose: 'not-installed'
        }
      })
    )
  ).toEqual([
    { id: 'claude', disabled: TAPPABLE },
    { id: 'codex', disabled: TAPPABLE }
  ])
})

it.each(['check-failed', 'too-old', 'not-installed'])(
  "keeps the bot's own agent on an older host that says it is %s",
  async (reason) => {
    expect(
      await sideChatsAfter(
        ok({ agents: ['codex', 'grok'], unavailable: { claude: reason, grok: 'not-installed' } })
      )
    ).toEqual([
      { id: 'claude', disabled: TAPPABLE },
      { id: 'codex', disabled: TAPPABLE }
    ])
  }
)

it("leaves out the bot's own agent when an older host says it is turned off", async () => {
  expect(await sideChatsAfter(ok({ agents: ['codex'], unavailable: { claude: 'off' } }))).toEqual([
    { id: 'codex', disabled: TAPPABLE }
  ])
})

const OWN_AGENT_ONLY: [string, RpcResponse][] = [
  ['the host lists none enabled', ok({ agents: [], newChatAgents: [] })],
  ['the read fails', { id: 'rpc-1', ok: false, error: { code: 'internal', message: 'boom' } }]
]

it.each(OWN_AGENT_ONLY)("offers only the bot's own agent when %s", async (_, reply) => {
  expect(await sideChatsAfter(reply)).toEqual([{ id: 'claude', disabled: TAPPABLE }])
})

it("never shows a list read for another bot's host until that bot's own answer lands", async () => {
  const first = createFakeRpcClient()
  const sheet = mountSideChats(first)
  await answer(first, 0, ok({ newChatAgents: [{ agent: 'claude' }, { agent: 'grok' }] }))
  expect(sheet.rows().map(({ id }) => id)).toEqual(['claude', 'grok'])

  // Another bot, on codex, on another computer: the first host's list would hide its own agent.
  mockRouteBot = {
    ...makeRouteBot(),
    bot: { ...makeRouteBot().bot, id: 'bot-2', agent: 'codex' },
    hostKey: 'host-2'
  }
  const second = createFakeRpcClient()
  sheet.switchTo(second)
  expect(sheet.rows()).toEqual([{ id: 'codex', disabled: TAPPABLE }])

  await answer(second, 0, ok({ newChatAgents: [{ agent: 'codex' }, { agent: 'kimi' }] }))
  expect(sheet.rows().map(({ id }) => id)).toEqual(['codex', 'kimi'])
})
