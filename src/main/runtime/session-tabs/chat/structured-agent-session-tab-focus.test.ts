// A chat focus reports focused only when its tab is open, a window took it and no newer focus won.
import { afterEach, expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_LIFECYCLE_METHODS } from '../../rpc/methods/terminal/terminal-lifecycle-methods'
import { structuredAgentSessionHostTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'

const WORKTREE_ID = 'repo::/scan'
const WINDOW_ID = 7
const LEAF = { tabId: 'tab', worktreeId: WORKTREE_ID, leafId: 'leaf' }

function chatRuntime(notifier: Partial<RuntimeNotifier>, openChats: string[]): OrcaRuntimeService {
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (id) => id === WINDOW_ID,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  // Only the published tab list and the terminal lookups are stubbed; the focus runs for real.
  Object.assign(runtime, {
    hasPublishedStructuredAgentSessionTab: (_workspaceId: string, sessionId: string) =>
      openChats.includes(sessionId),
    getExistingOrchestrationDb: () => null,
    getLiveLeafForHandle: () => ({ leaf: LEAF }),
    getLivePtyForHandle: () => ({
      pty: { connected: true, worktreeId: WORKTREE_ID, ptyId: 'pty-scan' },
      record: { tabId: LEAF.tabId }
    }),
    paneOfPty: () => ({ tabId: LEAF.tabId, paneKey: null }),
    getPtyManualTitle: () => 'scan'
  })
  runtime.attachWindow(WINDOW_ID)
  runtime.markGraphReady(WINDOW_ID)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focus reaches only the members each test supplies.
  runtime.setNotifier(notifier as RuntimeNotifier)
  return runtime
}

afterEach(() => {
  setRuntimeDesktopSurface(null)
})

it.each([
  // [what the window's send returned, focused]
  [true, true],
  [false, false],
  [undefined, false]
] as const)('an open chat whose send returned %s reports focused %s', async (sent, focused) => {
  const focusEditorTab = vi.fn(() => sent)
  const runtime = chatRuntime({ focusEditorTab }, ['chat-a'])
  await expect(runtime.focusStructuredAgentSessionTab(WORKTREE_ID, 'chat-a')).resolves.toBe(focused)
  expect(focusEditorTab).toHaveBeenCalledWith(
    structuredAgentSessionHostTabId('chat-a'),
    WORKTREE_ID,
    {
      userInitiated: true
    }
  )
})

it('a chat whose tab is not open is not focused and sends nothing', async () => {
  const focusEditorTab = vi.fn(() => true)
  const runtime = chatRuntime({ focusEditorTab }, [])
  await expect(runtime.focusStructuredAgentSessionTab(WORKTREE_ID, 'chat-a')).resolves.toBe(false)
  expect(focusEditorTab).not.toHaveBeenCalled()
})

it('a chat focus waiting behind a terminal reveal loses to a newer chat focus', async () => {
  let revealStarted = false
  let answerReveal = (_answer: { tabId: string; title: string }): void => {}
  const reveal = new Promise<{ tabId: string; title: string }>((resolve) => {
    answerReveal = resolve
  })
  const revealTerminalSession = () => {
    revealStarted = true
    return reveal
  }
  const focusEditorTab = vi.fn<NonNullable<RuntimeNotifier['focusEditorTab']>>(() => true)
  const runtime = chatRuntime({ focusEditorTab, revealTerminalSession }, ['chat-a', 'chat-b'])
  const terminal = new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS }).dispatch({
    id: 'focus',
    authToken: 'local',
    method: 'terminal.focus',
    params: { terminal: 'term_scan', navigation: 'host' }
  })
  await vi.waitFor(() => expect(revealStarted).toBe(true))
  const older = runtime.focusStructuredAgentSessionTab(WORKTREE_ID, 'chat-a')
  const newer = runtime.focusStructuredAgentSessionTab(WORKTREE_ID, 'chat-b')
  answerReveal({ tabId: 'tab', title: 'scan' })
  await expect(older).resolves.toBe(false)
  await expect(newer).resolves.toBe(true)
  await terminal
  expect(focusEditorTab.mock.calls.map(([tabId]) => tabId)).toEqual([
    structuredAgentSessionHostTabId('chat-b')
  ])
})
