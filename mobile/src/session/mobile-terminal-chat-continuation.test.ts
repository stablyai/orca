import { beforeEach, expect, it, vi } from 'vitest'
import {
  continueMobileTerminalInChat,
  type MobileTerminalChatContinuationScope
} from './mobile-terminal-chat-continuation'
import { resumeMobileStructuredAgentSession } from './native-chat/agent-session/mobile-structured-agent-session-launch'
import { readMobileNativeChatDraftText } from './native-chat/composer/drafts/mobile-native-chat-draft-store'
import { deliverTerminalWords } from './native-chat/composer/drafts/mobile-unsent-terminal-words'
import type { MobileTerminalChatContinuation } from './native-chat/history/mobile-terminal-chat-continuation-actions'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('../device-store/device-store', () => ({
  processDeviceStore: () => ({ read: async () => ({ status: 'ok', values: [null] }) })
}))
vi.mock('../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('./native-chat/history/MobileTerminalLossConfirm', () => ({
  askMobileTerminalStop: async () => true
}))
vi.mock('./native-chat/agent-session/mobile-structured-agent-session-launch', () => ({
  preflightMobileStructuredAgentResume: async () => null,
  resumeMobileStructuredAgentSession: vi.fn()
}))

let typed = ''
let presses = 0
const create = vi.mocked(resumeMobileStructuredAgentSession)
beforeEach(() => {
  typed = 'unsent words'
  presses = 1
  create.mockReset().mockResolvedValue({ kind: 'created', sessionId: 'chat' })
})

function terminalScope(
  worktreeId: string,
  close: (tabs: { current: unknown[] }) => boolean | null
) {
  const agentStatus = {
    state: 'done',
    stateStartedAt: 1,
    agentType: 'claude',
    paneKey: 'tab:leaf',
    providerSession: { id: 'conversation' }
  }
  const tab = {
    type: 'terminal',
    id: 'terminal-tab',
    terminal: 'term',
    title: 'Claude',
    agentStatus
  }
  const tabs: { current: unknown[] } = { current: [tab] }
  const toasts: string[] = []
  const closeSessionTab = vi.fn<(...args: unknown[]) => Promise<boolean | null>>(async () =>
    close(tabs)
  )
  const client = {
    sendRequest: async (method: string) => ({
      id: 'rpc',
      ok: true,
      result:
        method === 'terminal.read'
          ? { terminal: { tail: [], composer: { line: typed, typed: presses } } }
          : { process: { foregroundProcess: 'claude', hasChildProcesses: true } }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds every member the move reads.
  const scope = {
    route: { hostId: 'host', worktreeId },
    connection: { client, hostCapabilities: [] },
    tabState: { sessionTabsRef: tabs },
    creation: { creatingTerminalRef: { current: null }, setCreating: () => {} },
    selection: { pendingSelectionRef: { current: null } },
    feedback: { showToast: (message: string) => toasts.push(message) },
    tabReconciliation: { fetchSessionTabs: async () => {} },
    closeActions: { handleCloseSessionTab: closeSessionTab }
  } as unknown as MobileTerminalChatContinuationScope
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a terminal tab with the fields read here.
  const source = {
    tab,
    terminal: 'term',
    agent: 'claude',
    providerSessionId: 'conversation',
    paneKey: 'tab:leaf'
  } as unknown as MobileTerminalChatContinuation
  return { scope, source, toasts, closeSessionTab }
}

it('still opens the chat, with the unsent words, when only the reply to the close was lost', async () => {
  const { scope, source, toasts, closeSessionTab } = terminalScope('lost', (tabs) => {
    tabs.current = []
    return null
  })
  await continueMobileTerminalInChat(scope, source)
  // The host refuses the close once anyone typed more than was saved.
  expect(closeSessionTab).toHaveBeenCalledWith(source.tab, ['terminal-tab'], {
    expectedTerminal: 'term',
    expectedTyped: 1
  })
  expect(create).toHaveBeenCalledTimes(1)
  expect(toasts).toEqual([])
  await deliverTerminalWords('host', 'lost', [
    { type: 'agent-session', id: 'chat-tab', sessionId: 'chat' }
  ])
  expect(readMobileNativeChatDraftText('host\0lost\0chat-tab')).toBe('unsent words')
})

it('closes nothing when the line changed after it was saved', async () => {
  const { scope, source, closeSessionTab } = terminalScope('late', () => true)
  let reads = 0
  const { client } = scope.connection
  const send = client!.sendRequest
  client!.sendRequest = async (...args) => {
    // The last look before the close, after the move settled on the first two.
    if (args[0] === 'terminal.read' && ++reads === 3) {
      typed = 'other words entirely'
      presses += 1
    }
    return send(...args)
  }
  await continueMobileTerminalInChat(scope, source)
  expect(closeSessionTab).not.toHaveBeenCalled()
  // The saved words are no longer in the terminal, so its composer has them.
  expect(readMobileNativeChatDraftText('host\0late\0terminal-tab')).toBe('unsent words')
})
