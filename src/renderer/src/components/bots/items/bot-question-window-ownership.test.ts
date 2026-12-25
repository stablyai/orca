import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { useAppStore } from '@/store'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import {
  beginBotItemQuestionOpen,
  cancelBotItemQuestionOpen,
  targetBotItemQuestion,
  useBotItemQuestionChatTarget
} from './bot-item-question-chat-target'
import { openBotQuestionInOwnerWindow } from '../bot-question-cross-window'
import { questionHomeOwned, questionOwnedElsewhere } from './bot-question-destination'

vi.mock('sonner', () => ({ toast: { info: vi.fn() } }))

const home = 'folder:home'
const tabId = structuredAgentSessionTabId('chat')
const together: WindowOwnershipSnapshot = { claims: [], ownerByWorkspace: {} }
const poppedOut: WindowOwnershipSnapshot = {
  claims: [
    {
      windowKey: 'tab-window',
      claims: [{ kind: 'group', hostId: 'local', workspaceKey: home, groupId: 'group' }]
    }
  ],
  ownerByWorkspace: {},
  splitByWorkspace: {
    [workspaceIdentityOf('local', home)]: [
      { windowKey: 'tab-window', tabIds: [tabId], agentSessionIds: ['chat'] }
    ]
  }
}
const seeFrom = (windowKey: string, windowKind: string, openBot?: () => void) =>
  vi.stubGlobal('window', { api: { ownership: { windowKey, windowKind, openBot } } })
const here = () => questionHomeOwned(useAppStore.getState(), home, LOCAL_EXECUTION_HOST_ID, 'chat')
const elsewhere = () => questionOwnedElsewhere(home, LOCAL_EXECUTION_HOST_ID, 'chat')

beforeEach(() => setWindowOwnershipSnapshot(poppedOut, { hydrated: true }))
afterEach(() => {
  cancelBotItemQuestionOpen()
  setWindowOwnershipSnapshot(together, { hydrated: false })
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('gives a popped-out chat to exactly one window, and back when it returns', () => {
  seeFrom('main', 'main', () => {})
  expect([here(), elsewhere()]).toEqual([false, true])
  seeFrom('tab-window', 'tab', () => {})
  expect([here(), elsewhere()]).toEqual([true, false])
  setWindowOwnershipSnapshot(together, { hydrated: true })
  expect([here(), elsewhere()]).toEqual([false, true])
  seeFrom('main', 'main', () => {})
  expect([here(), elsewhere()]).toEqual([true, false])
})

it('offers no cross-window jump without a route or a known owner', () => {
  seeFrom('main', 'main')
  expect(elsewhere()).toBe(false)
  seeFrom('main', 'main', () => {})
  setWindowOwnershipSnapshot(poppedOut, { hydrated: false })
  expect(elsewhere()).toBe(false)
})

it('holds a jump in the tab window until the chat moves back, then says where it went', () => {
  seeFrom('tab-window', 'tab', () => {})
  targetBotItemQuestion({
    requestId: beginBotItemQuestionOpen(),
    hostId: LOCAL_EXECUTION_HOST_ID,
    sessionId: 'chat',
    workspaceId: home,
    tabId,
    itemUid: 'item',
    questionId: 'question'
  })
  expect(useBotItemQuestionChatTarget.getState().target).not.toBeNull()
  setWindowOwnershipSnapshot(together, { hydrated: true })
  expect(useBotItemQuestionChatTarget.getState().target).toBeNull()
  expect(toast.info).toHaveBeenCalledExactlyOnceWith('In another window')
})

it('reports an undelivered jump in the asking window, unless a newer question replaced it', async () => {
  const select = vi.fn(async () => ({ ok: true }))
  const answers: ((result: { ok: boolean }) => void)[] = []
  const openBot = () => new Promise<{ ok: boolean }>((resolve) => answers.push(resolve))
  vi.stubGlobal('window', {
    api: { ownership: { windowKey: 'other-window', windowKind: 'workspace', openBot, select } }
  })
  const ask = () =>
    openBotQuestionInOwnerWindow(fixtureCos, 'chat', { itemUid: 'item', questionId: 'question' })
  expect([ask(), ask()]).toEqual([true, true])
  answers[0]({ ok: false })
  await Promise.resolve()
  await Promise.resolve()
  expect(toast.info).not.toHaveBeenCalled()
  answers[1]({ ok: false })
  await vi.waitFor(() => expect(toast.info).toHaveBeenCalledExactlyOnceWith('In another window'))
  expect(select).not.toHaveBeenCalled()
})

it('says the jump was lost when the chat came back here before it was delivered', async () => {
  const answer = Promise.withResolvers<{ ok: boolean }>()
  vi.stubGlobal('window', {
    api: { ownership: { windowKey: 'main', windowKind: 'main', openBot: () => answer.promise } }
  })
  const bot = { ...fixtureCos, folderWorkspaceId: 'home' }
  const question = { itemUid: 'item', questionId: 'question' }
  expect(openBotQuestionInOwnerWindow(bot, 'chat', question)).toBe(true)
  setWindowOwnershipSnapshot(together, { hydrated: true })
  answer.resolve({ ok: false })
  await vi.waitFor(() =>
    expect(toast.info).toHaveBeenCalledExactlyOnceWith("Couldn't find that message.")
  )
})

const reopenedIn = (homeOwner?: string): WindowOwnershipSnapshot => ({
  claims: poppedOut.claims,
  ownerByWorkspace: homeOwner ? { [workspaceIdentityOf('local', home)]: homeOwner } : {},
  splitByWorkspace: {
    [workspaceIdentityOf('local', home)]: [
      { windowKey: 'tab-window', tabIds: ['agent-chat-tab-v1-id'], agentSessionIds: ['chat'] }
    ]
  }
})

it.each([undefined, 'bot-window'])(
  'sends a reopened detached chat to its own window (home owner: %s)',
  (homeOwner) => {
    setWindowOwnershipSnapshot(reopenedIn(homeOwner), { hydrated: true })
    const openBot = vi.fn(async () => ({ ok: true }))
    for (const [key, kind] of [
      ['main', 'main'],
      ['bot-window', 'bot']
    ]) {
      seeFrom(key, kind, openBot)
      expect([here(), elsewhere()]).toEqual([false, true])
      const bot = { ...fixtureCos, folderWorkspaceId: 'home' }
      expect(
        openBotQuestionInOwnerWindow(bot, 'chat', { itemUid: 'item', questionId: 'question' })
      ).toBe(true)
    }
    expect(openBot).toHaveBeenCalledTimes(2)
    seeFrom('tab-window', 'tab', openBot)
    expect([here(), elsewhere()]).toEqual([true, false])
  }
)

it('offers no jump when a detached tab may or may not be the chat', () => {
  const ws = workspaceIdentityOf('local', home)
  seeFrom('main', 'main', () => {})
  setWindowOwnershipSnapshot(
    {
      claims: poppedOut.claims,
      ownerByWorkspace: { [ws]: 'bot-window' },
      splitByWorkspace: { [ws]: [{ windowKey: 'tab-window', tabIds: ['agent-chat-tab-v1-id'] }] }
    },
    { hydrated: true }
  )
  expect([here(), elsewhere()]).toEqual([false, false])
})
