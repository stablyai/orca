import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { makeBotScope, makeRouteBot } from './mobile-session-bot.test-fixture'
import { useMobileSessionBot } from './use-mobile-session-bot'

const mockRouteBot = makeRouteBot()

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
vi.mock('../bots/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('./use-session-route-request', () => ({ useSessionRouteRequest: () => null }))
vi.mock('../bots/use-route-bot', () => ({ useRouteBot: () => mockRouteBot }))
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
})

/** The bot's side chats once the host answers `bots.agentChoices` with `reply`. */
async function sideChatsAfter(reply: RpcResponse) {
  const client = createFakeRpcClient()
  const scope = makeBotScope({
    worktreeId: 'wt-1',
    handlePanelTap: vi.fn(),
    client,
    showCreateTabDrawer: true
  })
  const seen: { actions: ReturnType<typeof useMobileSessionBot>['botNewTabActions'] } = {
    actions: null
  }
  function Harness() {
    seen.actions = useMobileSessionBot(scope).botNewTabActions
    return null
  }
  act(() => {
    mounted.push(create(createElement(Harness)))
  })
  expect(client.requests.map((request) => request.method)).toEqual(['bots.agentChoices'])
  await act(async () => {
    client.requests[0]?.resolve(reply)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return (seen.actions?.sideChats ?? []).map(({ id, disabled }) => ({ id, disabled }))
}

// What New bot offers there includes agents that would install first; + offers only enabled ones.
const NEW_BOT_AGENTS = ['claude', 'codex', 'antigravity', 'grok', 'copilot', 'kimi', 'goose']

it("lists only the agents the host's + menu offers, the bot's own first and always tappable", async () => {
  expect(
    await sideChatsAfter({
      id: 'rpc-1',
      ok: true,
      result: {
        agents: NEW_BOT_AGENTS,
        newChatAgents: [
          { agent: 'codex' },
          { agent: 'claude', unavailable: 'check-failed' },
          { agent: 'pi', unavailable: 'too-old' }
        ]
      }
    })
  ).toEqual([
    { id: 'claude', disabled: undefined },
    { id: 'codex', disabled: undefined },
    { id: 'pi', disabled: true }
  ])
})

it('lists only the agents an older host can start now when it sends no + menu list', async () => {
  expect(
    await sideChatsAfter({
      id: 'rpc-1',
      ok: true,
      result: {
        agents: NEW_BOT_AGENTS,
        unavailable: {
          antigravity: 'not-installed',
          grok: 'not-installed',
          copilot: 'not-installed',
          kimi: 'not-installed',
          goose: 'not-installed'
        }
      }
    })
  ).toEqual([
    { id: 'claude', disabled: undefined },
    { id: 'codex', disabled: undefined }
  ])
})

const OWN_AGENT_ONLY: [string, RpcResponse][] = [
  [
    'the host lists none enabled',
    { id: 'rpc-1', ok: true, result: { agents: [], newChatAgents: [] } }
  ],
  ['the read fails', { id: 'rpc-1', ok: false, error: { code: 'internal', message: 'boom' } }]
]

it.each(OWN_AGENT_ONLY)("offers only the bot's own agent when %s", async (_, reply) => {
  expect(await sideChatsAfter(reply)).toEqual([{ id: 'claude', disabled: undefined }])
})
