import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import { BotSessionLinkResolver } from './BotSessionLinkResolver'

// A link to a group member's chat opens its room: over the computer's screen, as a chat's link does,
// and when the room can't be found the reason is the one other opens of that chat give.

const mocks = vi.hoisted(() => {
  const opened: { current: unknown } = { current: null }
  const computer: { current: unknown } = { current: null }
  return {
    computer,
    alert: vi.fn(),
    push: vi.fn(),
    openSession: vi.fn(),
    openHostRoute: vi.fn(),
    opened
  }
})

vi.hoisted(() => Object.assign(globalThis, { __DEV__: false }))
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert } }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('../../new-workspace/NewWorkspaceLoadingDrawer', () => ({
  NewWorkspaceLoadingDrawer: () => null
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values?.[name] ?? '')
}))
vi.mock('../../session/use-open-mobile-session', () => ({
  useOpenMobileSession: () => mocks.openSession
}))
// The resolver's other host reads load native modules; a room open calls none of them.
vi.mock('./use-bot-link-host-answers', () => ({ BOT_LINK_HOST_WAIT_MS: 0 }))
vi.mock('../core/host-bots-read', () => ({}))
vi.mock('../../i18n/ui-intl-locale', () => ({ getUiIntlLocale: () => 'en' }))
vi.mock('./pending-bot-link', () => ({
  abortWhenNotPending: () => () => {},
  botLinkPublishGeneration: () => 1
}))
vi.mock('./bot-session-link-locate', () => ({
  locateBotSessionLink: async () => ({
    kind: 'open',
    session: {
      computer: mocks.computer.current,
      client: CLIENT,
      sessionId: 'bot-group-member-g1-alpha',
      worktreeId: 'home-alpha',
      current: () => true,
      authority: { sessionId: 'bot-group-member-g1-alpha', worktreeId: 'home-alpha' }
    }
  })
}))
vi.mock('../../session/native-chat/agent-session/open-mobile-structured-session', () => ({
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

async function resolve(opened: unknown, computer: BotLinkComputerAnswer = COMPUTER) {
  mocks.opened.current = opened
  mocks.computer.current = computer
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
          computers: new Map([['desktop', computer]]),
          clientFor: () => CLIENT,
          failed: false
        },
        onOpenRoom: mocks.openHostRoute,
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

it('says why a member’s room could not be found, as other opens of that chat do', async () => {
  await resolve({ kind: 'failed', failure: { reason: 'gone', beforeEffects: true }, room: true })
  expect(mocks.alert).toHaveBeenLastCalledWith(
    'Couldn’t open this link',
    "Agent's chat is no longer on this host, so it cannot be reopened here."
  )
  await resolve({
    kind: 'failed',
    failure: { reason: 'unreachable', beforeEffects: false },
    room: true
  })
  expect(mocks.alert).toHaveBeenLastCalledWith(
    'Couldn’t open this link',
    "Agent's chat is not available yet. Retry in a moment."
  )
  // Too old to list its groups: the link's own update notice.
  await resolve({
    kind: 'failed',
    failure: { reason: 'unsupported', beforeEffects: true, code: 'method_not_found' },
    room: true
  })
  expect(mocks.alert.mock.lastCall?.[1]).toBe('Opening this link needs a newer version.')
  await resolve({
    kind: 'failed',
    failure: { reason: 'unsupported', beforeEffects: true, code: 'runtime_compat_block' },
    room: true
  })
  expect(mocks.alert.mock.lastCall?.[1]).toBe('Opening this link needs a newer version.')
})

it('gives a refused room the usual failure line, not the update notice', async () => {
  for (const code of ['forbidden', 'invalid_argument']) {
    await resolve({
      kind: 'failed',
      failure: { reason: 'unsupported', beforeEffects: true, code },
      room: true
    })
    expect(mocks.alert).toHaveBeenLastCalledWith(
      'Couldn’t open this link',
      'Studio Mac couldn’t open this chat. Try the link again.'
    )
  }
})

it('keeps the lines for a chat that is not a member’s', async () => {
  await resolve({ kind: 'failed', failure: { reason: 'gone', beforeEffects: true } })
  expect(mocks.alert).toHaveBeenLastCalledWith(
    'Couldn’t open this link',
    'Studio Mac couldn’t open this chat. Try the link again.'
  )
  await resolve({ kind: 'failed', failure: { reason: 'workspace-missing', beforeEffects: true } })
  expect(mocks.alert).toHaveBeenLastCalledWith(
    'Couldn’t open this link',
    'This chat’s workspace is no longer available on Studio Mac.'
  )
})

it('binds a relayed server’s room to the peer the link was checked against', async () => {
  const relayed: BotLinkComputerAnswer = {
    ...COMPUTER,
    executionHost: 'runtime:build-box',
    peer: 'fingerprint-1'
  }
  await resolve({ kind: 'room', groupId: 'g1' }, relayed)
  expect(mocks.openHostRoute).toHaveBeenCalledWith('desktop', {
    name: '[hostId]/group/[groupId]',
    params: {
      hostId: 'desktop',
      groupId: 'g1',
      executionHost: 'runtime:build-box',
      expectedPeerFingerprint: 'fingerprint-1'
    }
  })
})
