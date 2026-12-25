import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { Alert } from 'react-native'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { HostStackNavigationState } from '../../navigation/host-stack-navigation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import { BotLinkRouter } from './BotLinkRouter'
import { publishBotLink, readPendingBotLink } from './pending-bot-link'

// A chat or member's room opened from outside its computer's screen lands once that screen commits,
// though the link's steps are gone by then.

const nav = vi.hoisted(() => {
  const root: { state: HostStackNavigationState | undefined } = { state: undefined }
  const opened: { current: unknown } = { current: undefined }
  return {
    ...root,
    listeners: new Set<() => void>(),
    opened,
    dispatch: vi.fn(),
    push: vi.fn(),
    replace: vi.fn()
  }
})

vi.hoisted(() => Object.assign(globalThis, { __DEV__: false }))
vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }))
vi.mock('expo-router', () => {
  const router = { push: nav.push, replace: nav.replace }
  const navigation = {
    addListener: (_event: 'state', listener: () => void) => {
      nav.listeners.add(listener)
      return () => nav.listeners.delete(listener)
    },
    dispatch: nav.dispatch
  }
  const container = { isReady: () => true, getRootState: () => nav.state }
  return {
    useRouter: () => router,
    useNavigation: () => navigation,
    useNavigationContainerRef: () => container
  }
})
// The link's screens and copy load native modules and the catalog; a room open reaches none of them.
vi.mock('../../components/sheets/PickerModal', () => ({ PickerModal: () => null }))
vi.mock('../../host-catalog/selection/use-connected-host-picker', () => ({
  hostPickerOptions: () => []
}))
vi.mock('../../new-workspace/NewWorkspaceLoadingDrawer', () => ({
  NewWorkspaceLoadingDrawer: () => null
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../i18n/ui-intl-locale', () => ({ getUiIntlLocale: () => 'en' }))
vi.mock('./bot-link-copy', () => ({ botLinkMissingLine: () => 'missing' }))
vi.mock('./bot-link-notice', () => ({}))
vi.mock('./bot-access-request-redeem', () => ({}))
vi.mock('../core/host-bots-read', () => ({}))
vi.mock('../chats/use-open-bot-home', () => ({
  botPlaceClient: () => null,
  useOpenBotHome: () => () => {}
}))
vi.mock('./use-bot-link-host-answers', () => ({
  BOT_LINK_HOST_WAIT_MS: 0,
  useBotLinkHostAnswers: () => GATE
}))
vi.mock('./bot-session-link-locate', () => ({
  locateBotSessionLink: async () => ({
    kind: 'open',
    session: {
      computer: COMPUTER,
      client: CLIENT,
      sessionId: 'bot-group-member-g1-alpha',
      worktreeId: 'home-alpha',
      current: () => true,
      authority: { sessionId: 'bot-group-member-g1-alpha', worktreeId: 'home-alpha' }
    }
  })
}))
vi.mock('../../session/native-chat/agent-session/open-mobile-structured-session', () => ({
  openMobileStructuredSession: async () => nav.opened.current
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only getState
const CLIENT = { getState: () => 'connected' } as unknown as RpcClient
const COMPUTER: BotLinkComputerAnswer = {
  key: 'desktop',
  pairedHostId: 'desktop',
  executionHost: LOCAL_EXECUTION_HOST_ID,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the answer's kind is read
  answer: { kind: 'bots' } as never
}
const GATE = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and name are read
  hosts: [{ id: 'desktop', name: 'Studio Mac' }] as never,
  answers: [],
  computers: new Map([['desktop', COMPUTER]]),
  clientFor: () => CLIENT,
  failed: false
}
const HOME: HostStackNavigationState = { key: 'root', index: 0, routes: [{ name: 'index' }] }
const HOST_LIST: HostStackNavigationState = {
  key: 'root',
  index: 1,
  routes: [
    { name: 'index' },
    {
      name: 'h',
      state: {
        key: 'host-stack',
        index: 0,
        routes: [{ key: 'list', name: '[hostId]/index', params: { hostId: 'desktop' } }]
      }
    }
  ]
}

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  nav.listeners.clear()
  vi.clearAllMocks()
})

const ROOM_OPENED = { kind: 'room', groupId: 'g1', threadId: 't1' }

async function publishSessionLink(opened: unknown): Promise<void> {
  nav.opened.current = opened
  await act(async () => {
    publishBotLink({
      kind: 'session',
      botId: 'alpha',
      sessionId: 'bot-group-member-g1-alpha',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked locate ignores it
      conversation: {} as never
    })
    await new Promise((settle) => setTimeout(settle, 0))
  })
}

async function openRoomByLink(): Promise<void> {
  nav.state = HOME
  await act(async () => {
    renderer = create(createElement(BotLinkRouter))
  })
  await publishSessionLink(ROOM_OPENED)
}

function commitHostScreen(): void {
  nav.state = HOST_LIST
  act(() => nav.listeners.forEach((listener) => listener()))
}

it('opens the room once the computer’s screen commits, after the link has finished', async () => {
  await openRoomByLink()
  expect(nav.push).toHaveBeenCalledWith('/h/desktop')
  // The link's steps, the resolver among them, have unmounted.
  expect(readPendingBotLink()).toBeNull()

  commitHostScreen()
  expect(nav.dispatch).toHaveBeenCalledWith({
    type: 'PUSH',
    target: 'host-stack',
    payload: {
      name: '[hostId]/group/[groupId]',
      params: { hostId: 'desktop', groupId: 'g1', threadId: 't1' }
    }
  })
})

it('drops a waiting room once a newer link arrives, even one that opens nothing', async () => {
  await openRoomByLink()
  // No computer lists this bot, so the newer link only says so.
  await act(async () => {
    publishBotLink({ kind: 'bot', botId: 'gone' })
  })
  expect(Alert.alert).toHaveBeenCalledWith('Bot not found', 'missing')

  commitHostScreen()
  expect(nav.dispatch).not.toHaveBeenCalled()
})

it('opens a chat link tapped while another open is still waiting', async () => {
  await openRoomByLink()
  await publishSessionLink({ kind: 'opened', target: { worktreeId: 'home-alpha' } })
  expect(readPendingBotLink()).toBeNull()

  commitHostScreen()
  expect(nav.push).toHaveBeenCalledTimes(1)
  expect(nav.dispatch).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(nav.dispatch.mock.calls)).toContain('home-alpha')
})
