import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { callAgentSession } from './native-chat/agent-session/mobile-structured-agent-session-rpc'
import { sendMobileStructuredAgentSessionMessage } from './native-chat/agent-session/mobile-structured-agent-session-send'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatDraftText,
  readMobileNativeChatSkillOrigin,
  recordMobileNativeChatSkillPick,
  setMobileNativeChatDraftText
} from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from './native-chat/conversation/mobile-native-chat-scope-key'
import { useHomeChatCheck, type HomeChatCheck } from './native-chat/home-chat-confirmation-store'
import type { PendingSessionSelection } from './tabs/pending-session-selection'
import { useHomeChatConfirmation } from './use-home-chat-confirmation'

const url = vi.hoisted((): { params: Record<string, string> } => ({ params: {} }))
vi.mock('expo-router', () => ({
  useLocalSearchParams: () => url.params,
  useNavigation: () => ({
    setParams: (params: Record<string, undefined>) => {
      for (const name of Object.keys(params)) {
        delete url.params[name]
      }
    }
  })
}))
vi.mock('../transport/connection/client-context.web', () => ({
  usePageBridgeClient: () => ({
    getShellSession: () => null,
    clearRouteParam: () => undefined,
    onRouteUpdate: () => () => undefined
  })
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios }
}))

const tab = (sessionId: string) => ({
  type: 'agent-session' as const,
  id: `tab-${sessionId}`,
  sessionId,
  agent: 'claude' as const,
  title: sessionId,
  isActive: false
})
const tabs = [tab('old-home'), tab('new-home'), tab('newer-home'), tab('side')]
const draftOf = (sessionId: string) =>
  mobileNativeChatScopeKey('host-1', 'folder-1', `tab-${sessionId}`)!

type Reply = { ok: boolean; result?: unknown; error?: { code: string; message: string } }
// The computer: answers `bots.chat.open` when told to, and records every message that reaches it.
let opens: { resolve: (reply: Reply) => void; reject: (error: Error) => void }[]
let delivered: string[]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook and the send path call only these two.
const client = {
  getState: () => 'connected',
  sendRequest: (
    method: string,
    params: { envelope?: { sessionId: string }; sessionId?: string }
  ) => {
    if (method === 'bots.chat.open') {
      return new Promise<Reply>((resolve, reject) => opens.push({ resolve, reject }))
    }
    delivered.push(`${method} ${params.envelope?.sessionId ?? params.sessionId}`)
    return Promise.resolve({ ok: true, result: { ok: true, value: {}, cursor: null } })
  }
} as unknown as RpcClient

let renderer: ReactTestRenderer | undefined
let pane: { value: string } | null = null
let check: HomeChatCheck | null = null

// What the tab row records when the person picks a tab; a host snapshot records nothing.
const picked: { current: PendingSessionSelection | null } = { current: null }

function Screen(props: { active: string; connState: ConnectionState }): null {
  pane = useHomeChatConfirmation({
    client,
    connState: props.connState,
    hostId: 'host-1',
    worktreeId: 'folder-1',
    sessionTabs: tabs,
    activeSessionTabId: `tab-${props.active}`,
    pendingSelectionRef: picked
  })
  check = useHomeChatCheck('old-home')
  return null
}

async function show(active: string, connState: ConnectionState = 'connected'): Promise<void> {
  await act(async () => {
    const element = createElement(Screen, { active, connState })
    if (renderer) {
      renderer.update(element)
    } else {
      renderer = create(element)
    }
  })
}

const answer = (sessionId: string) =>
  act(async () => opens.at(-1)!.resolve({ ok: true, result: { sessionId } }))

const retry = () =>
  act(async () => {
    if (check?.status === 'failed') {
      check.retry()
    }
  })

const send = (sessionId: string) =>
  sendMobileStructuredAgentSessionMessage({
    client,
    sessionId,
    expectedRuntimeFence: 1,
    text: 'ship it',
    attachments: [],
    clientMessageId: 'message-1',
    onError: () => undefined
  })

beforeEach(() => {
  opens = []
  delivered = []
  picked.current = null
  for (const { sessionId } of tabs) {
    setMobileNativeChatDraftText(draftOf(sessionId), '')
    updateMobileNativeChatDraftInputs(draftOf(sessionId), () => ({
      images: [],
      files: [],
      skills: []
    }))
  }
  url.params = { homeChat: 'bot-1/old-home', paneIntent: 'tap-1' }
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

it('delivers nothing to a listed Home Chat until the computer confirms it', async () => {
  await show('old-home')
  expect(await send('old-home')).toBe('rejected')
  expect(delivered).toEqual([])

  await answer('old-home')
  await send('old-home')
  expect(delivered).toEqual(['agentSession.send old-home'])
  expect(pane).toBeNull()
})

it('moves to the Home Chat that replaced it, with the draft, and never sends to the old one', async () => {
  await show('old-home')
  setMobileNativeChatDraftText(draftOf('old-home'), 'half a thought')
  updateMobileNativeChatDraftInputs(draftOf('old-home'), (inputs) => ({
    ...inputs,
    images: [{ id: 'photo', path: '/tmp/photo.png', previewUri: 'file:///tmp/photo.png' }]
  }))
  await answer('new-home')
  expect(pane?.value).toBe(chatPaneKey('new-home'))
  await send('old-home')
  expect(delivered).toEqual([])

  await show('new-home')
  expect(readMobileNativeChatDraftText(draftOf('new-home'))).toBe('half a thought')
  expect(readMobileNativeChatDraftInputs(draftOf('new-home')).images).toHaveLength(1)
  expect(readMobileNativeChatDraftText(draftOf('old-home'))).toBe('')
  await send('new-home')
  expect(delivered).toEqual(['agentSession.send new-home'])
})

it('stays held after a failed or refused check until a retry confirms it', async () => {
  await show('old-home')
  await act(async () => opens[0]!.reject(new Error('Request timed out')))
  expect(check?.status).toBe('failed')
  await send('old-home')
  expect(delivered).toEqual([])

  await retry()
  await act(async () =>
    opens[1]!.resolve({ ok: false, error: { code: 'bots_disabled', message: 'off' } })
  )
  expect(check?.status).toBe('failed')

  await retry()
  await answer('old-home')
  await send('old-home')
  expect(delivered).toEqual(['agentSession.send old-home'])
})

it('waits out a lost connection and asks again once it is back', async () => {
  await show('old-home', 'reconnecting')
  expect(opens).toHaveLength(0)
  await send('old-home')
  expect(delivered).toEqual([])

  await show('old-home')
  await answer('old-home')
  await send('old-home')
  expect(delivered).toEqual(['agentSession.send old-home'])
})

it('leaves the tab the person went to, and holds the replaced chat until they come back', async () => {
  await show('old-home')
  setMobileNativeChatDraftText(draftOf('old-home'), 'left behind')
  await show('side')
  await answer('new-home')
  expect(pane).toBeNull()
  await send('old-home')
  expect(delivered).toEqual([])

  await show('old-home')
  expect(pane?.value).toBe(chatPaneKey('new-home'))
  await show('new-home')
  expect(readMobileNativeChatDraftText(draftOf('new-home'))).toBe('left behind')
})

it('sends at once in a chat opened any other way', async () => {
  url.params = { paneIntent: 'tap-1' }
  await show('old-home')
  await send('old-home')
  expect(delivered).toEqual(['agentSession.send old-home'])
  expect(opens).toHaveLength(0)
})

it('takes a staged agent choice along, and keeps the one made there when none was made here', async () => {
  const here = { agent: 'codex', permissionMode: 'plan', pickedFromAgent: 'claude' }
  const there = { agent: 'gemini', pickedFromAgent: 'claude' }
  const stage = (sessionId: string, targetSelection: typeof there) =>
    updateMobileNativeChatDraftInputs(draftOf(sessionId), (inputs) => ({
      ...inputs,
      targetSelection
    }))
  const stagedThere = () => readMobileNativeChatDraftInputs(draftOf('new-home')).targetSelection

  await show('old-home')
  stage('old-home', here)
  stage('new-home', there)
  await answer('new-home')
  await show('new-home')
  expect(stagedThere()).toEqual(here)

  url.params = { homeChat: 'bot-1/old-home', paneIntent: 'tap-2' }
  stage('new-home', there)
  await show('old-home')
  await answer('new-home')
  await show('new-home')
  expect(stagedThere()).toEqual(there)
})

it('asks again on reconnect when the connection dropped while the new chat was opening', async () => {
  await show('old-home')
  await answer('new-home')
  const first = pane
  await show('old-home', 'reconnecting')
  await send('old-home')
  expect(delivered).toEqual([])

  await show('old-home')
  expect(opens).toHaveLength(2)
  await answer('new-home')
  expect(pane?.value).toBe(chatPaneKey('new-home'))
  // Pane navigation applies each request object once, so the retry must be a new one.
  expect(pane).not.toBe(first)
})

it('holds the old chat again when a drop undoes the switch before the host heard of it', async () => {
  await show('old-home')
  setMobileNativeChatDraftText(draftOf('old-home'), 'half a thought')
  await answer('new-home')
  await show('new-home')
  await show('new-home', 'reconnecting')
  await show('old-home')
  await send('old-home')
  expect(delivered).toEqual([])

  await answer('new-home')
  await show('new-home')
  expect(readMobileNativeChatDraftText(draftOf('new-home'))).toBe('half a thought')
})

it('lets the person send in the old chat when they go back to it themselves', async () => {
  await show('old-home')
  await answer('new-home')
  await show('new-home')
  picked.current = { kind: 'tab', tabId: 'tab-old-home' }
  await show('old-home')
  await send('old-home')
  expect(delivered).toEqual(['agentSession.send old-home'])
})

it('holds the old chat, with a retry, when it comes back without anyone picking it', async () => {
  await show('old-home')
  await answer('new-home')
  await show('new-home')
  await show('old-home')
  await send('old-home')
  expect(delivered).toEqual([])
  expect(check?.status).toBe('failed')

  await retry()
  await answer('new-home')
  expect(pane?.value).toBe(chatPaneKey('new-home'))
})

it('asks again when the connection was already down as the new chat appeared', async () => {
  await show('old-home')
  await answer('new-home')
  await show('new-home', 'reconnecting')
  await show('old-home')
  await send('old-home')
  expect(delivered).toEqual([])
  expect(opens).toHaveLength(2)
})

it('brings the draft along when the retry names yet another chat', async () => {
  await show('old-home')
  setMobileNativeChatDraftText(draftOf('old-home'), 'half a thought')
  await answer('new-home')
  await show('new-home')
  await show('new-home', 'reconnecting')
  await show('old-home')
  await answer('newer-home')
  await show('newer-home')
  expect(readMobileNativeChatDraftText(draftOf('newer-home'))).toBe('half a thought')
  expect(readMobileNativeChatDraftText(draftOf('new-home'))).toBe('')
})

it.each([
  ['a third chat', 'newer-home'],
  ['the listed chat after all', 'old-home']
])('keeps the newest draft and staged choice when the retry names %s', async (_name, named) => {
  const stage = (agent: string) =>
    updateMobileNativeChatDraftInputs(draftOf('old-home'), (inputs) => ({
      ...inputs,
      targetSelection: { agent, pickedFromAgent: 'claude' }
    }))
  await show('old-home')
  setMobileNativeChatDraftText(draftOf('old-home'), 'half a thought')
  stage('codex')
  await answer('new-home')
  await show('new-home')
  await show('new-home', 'reconnecting')
  // The host never heard of the switch, so the old chat is back and another agent is picked in it.
  await show('old-home')
  stage('gemini')
  await answer(named)
  await show(named)
  expect(readMobileNativeChatDraftInputs(draftOf(named)).targetSelection?.agent).toBe('gemini')
  expect(readMobileNativeChatDraftText(draftOf(named))).toBe('half a thought')
  expect(readMobileNativeChatDraftText(draftOf('new-home'))).toBe('')
})

it('keeps a picked skill a skill when its draft moves', async () => {
  await show('old-home')
  setMobileNativeChatDraftText(draftOf('old-home'), '/usage')
  recordMobileNativeChatSkillPick(draftOf('old-home'), { token: '/usage', path: '/skills/usage' })
  await answer('new-home')
  await show('new-home')
  // Without its origin, Send would open Orca's own Usage command and drop the draft.
  expect(readMobileNativeChatSkillOrigin(draftOf('new-home'), null)).toBe('/usage')
})

it('still holds after its page reloads before the answer', async () => {
  await show('old-home')
  await act(async () => renderer?.unmount())
  renderer = undefined
  await show('old-home')
  await send('old-home')
  expect(delivered).toEqual([])

  await answer('old-home')
  await send('old-home')
  expect(delivered).toEqual(['agentSession.send old-home'])
})

it('still reports whether the chat is on screen while held', async () => {
  await show('old-home')
  await callAgentSession(client, 'agentSession.liveTextShown', {
    sessionId: 'old-home',
    viewerId: 'viewer-1',
    shown: false,
    seq: 1
  })
  expect(delivered).toEqual(['agentSession.liveTextShown old-home'])
})
