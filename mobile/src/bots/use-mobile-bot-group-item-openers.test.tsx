import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../src/shared/bots/bot-group'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { PhoneBot } from './core/host-bots-operations'
import { useMobileBotGroupItemOpeners } from './use-mobile-bot-group-item-openers'

// An Items row for a member whose chat this room's group info doesn't list yet: the host still names
// this room, and it opens in place rather than stacking the same room again.

const mocks = vi.hoisted(() => {
  const opened: { current: unknown } = { current: null }
  return { push: vi.fn(), opened }
})

vi.mock('../navigation/route-handoff', () => ({ useRouteHandoff: () => ({ push: mocks.push }) }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../session/use-open-mobile-session', () => ({ useOpenMobileSession: () => vi.fn() }))
vi.mock('./chats/use-open-bot-home', () => ({ useOpenBotHome: () => vi.fn() }))
vi.mock('./items/bot-item-file-open', () => ({ openBotItemFile: vi.fn() }))
vi.mock('./items/bot-item-worker-open', () => ({ openBotItemWorker: vi.fn() }))
vi.mock('../session/native-chat/agent-session/open-mobile-structured-session', () => ({
  openMobileStructuredSession: async () => mocks.opened.current
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed to the mocked open
const client = {} as RpcClient
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads only id and threads
const group = { id: 'g1', members: [], threads: [] } as unknown as BotGroup
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads only these fields
const bot = { id: 'alpha', name: 'Alpha', folderWorkspaceId: 'home-alpha' } as unknown as PhoneBot

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.clearAllMocks()
})

function openers(onOpenRoom: (threadId: string | undefined) => void) {
  let got: ReturnType<typeof useMobileBotGroupItemOpeners> | undefined
  function Probe() {
    got = useMobileBotGroupItemOpeners({
      client,
      hostId: 'desktop',
      group,
      onClose: () => {},
      onOpenRoom,
      showToast: () => {}
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Probe))
  })
  return got!
}

const settle = () => act(async () => await new Promise((done) => setTimeout(done, 0)))

it('opens this room in place when the host finds the chat in it', async () => {
  const onOpenRoom = vi.fn()
  mocks.opened.current = { kind: 'room', groupId: 'g1', threadId: 't1' }
  openers(onOpenRoom).chat(bot, 'bot-group-member-g1-alpha', false)
  await settle()
  expect(onOpenRoom).toHaveBeenCalledWith('t1')
  expect(mocks.push).not.toHaveBeenCalled()
})

it('pushes another group’s room as before', async () => {
  const onOpenRoom = vi.fn()
  mocks.opened.current = { kind: 'room', groupId: 'g2', threadId: undefined }
  openers(onOpenRoom).chat(bot, 'bot-group-member-g2-alpha', false)
  await settle()
  expect(onOpenRoom).not.toHaveBeenCalled()
  expect(mocks.push).toHaveBeenCalledWith('/h/desktop/group/g2')
})
