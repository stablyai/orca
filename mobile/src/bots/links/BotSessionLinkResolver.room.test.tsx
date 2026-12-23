import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import { BotSessionLinkResolver } from './BotSessionLinkResolver'

// A link to a group member's chat opens its room over the computer's screen, as a chat's link does.

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  push: vi.fn(),
  openSession: vi.fn(),
  openHostRoute: vi.fn(),
  opened: { current: null as unknown }
}))

vi.mock('react-native', () => ({ Alert: { alert: mocks.alert } }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('../new-workspace/NewWorkspaceLoadingDrawer', () => ({ NewWorkspaceLoadingDrawer: () => null }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values?.[name] ?? '')
}))
vi.mock('../session/use-open-mobile-session', () => ({ useOpenMobileSession: () => mocks.openSession }))
vi.mock('../navigation/use-open-host-stack-route', () => ({
  useOpenHostStackRoute: () => mocks.openHostRoute
}))
vi.mock('./pending-bot-link', () => ({
  abortWhenNotPending: () => () => {},
  botLinkPublishGeneration: () => 1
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
vi.mock('../session/native-chat/agent-session/open-mobile-structured-session', () => ({
  openMobileStructuredSession: async () => mocks.opened.current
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

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.clearAllMocks()
})

async function resolve(opened: unknown) {
  mocks.opened.current = opened
  const onDone = vi.fn()
  await act(async () => {
    renderer = create(
      createElement(BotSessionLinkResolver, {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed to the mocked watcher
        link: { id: 1, target: {} } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked locate ignores it
        target: { botId: 'alpha', sessionId: 'bot-group-member-g1-alpha' } as never,
        gate: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and name are read
          hosts: [{ id: 'desktop', name: 'Studio Mac' }] as never,
          answers: [],
          computers: new Map([['desktop', COMPUTER]]),
          clientFor: () => CLIENT,
          failed: false
        },
        onDone,
        onFallBack: () => {}
      })
    )
  })
  await act(async () => {
    await new Promise((settle) => setTimeout(settle, 0))
  })
  return onDone
}

it('opens the room over the computer’s screen, not as a bare push', async () => {
  const onDone = await resolve({ kind: 'room', groupId: 'g1', threadId: 't1' })
  expect(mocks.openHostRoute).toHaveBeenCalledWith('desktop', {
    name: '[hostId]/group/[groupId]',
    params: { hostId: 'desktop', groupId: 'g1', threadId: 't1' }
  })
  expect(mocks.push).not.toHaveBeenCalled()
  expect(onDone).toHaveBeenCalled()
})
