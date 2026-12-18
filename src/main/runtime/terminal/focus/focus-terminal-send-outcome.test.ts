// terminal.focus reports navigated only for a send a window took or a reveal a window answered.
import { afterEach, expect, it } from 'vitest'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_LIFECYCLE_METHODS } from '../../rpc/methods/terminal/terminal-lifecycle-methods'

const WORKTREE_ID = 'repo::/scan'
const WINDOW_ID = 7
const LEAF = { tabId: 'tab', worktreeId: WORKTREE_ID, leafId: 'leaf' }

function windowRuntime(notifier: Partial<RuntimeNotifier>): OrcaRuntimeService {
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (id) => id === WINDOW_ID,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const repo = { id: 'repo', path: '/scan', displayName: 'scan', badgeColor: '', addedAt: 0 }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepos: () => [repo]
    })
  )
  Object.assign(runtime, { getExistingOrchestrationDb: () => null })
  runtime.attachWindow(WINDOW_ID)
  runtime.markGraphReady(WINDOW_ID)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focus reaches only the members each test supplies.
  runtime.setNotifier(notifier as RuntimeNotifier)
  return runtime
}

function focusRuntime(notifier: Partial<RuntimeNotifier>, livePty = false): OrcaRuntimeService {
  const runtime = windowRuntime(notifier)
  // Only the terminal lookups and the mail database are stubbed; the focus runs for real.
  Object.assign(runtime, {
    getLiveLeafForHandle: () => ({ leaf: LEAF }),
    getLivePtyForHandle: () =>
      livePty
        ? {
            pty: { connected: true, worktreeId: WORKTREE_ID, ptyId: 'pty-scan' },
            record: { tabId: LEAF.tabId }
          }
        : null,
    paneOfPty: () => ({ tabId: LEAF.tabId, paneKey: null }),
    getPtyManualTitle: () => 'scan'
  })
  return runtime
}

function focus(runtime: OrcaRuntimeService) {
  return new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS }).dispatch({
    id: 'focus',
    authToken: 'local',
    method: 'terminal.focus',
    params: { terminal: 'term_scan', navigation: 'host' }
  })
}

afterEach(() => {
  setRuntimeDesktopSurface(null)
})

it('only lets the local CLI switch to a chat with a current, visible tab on this host', async () => {
  const session = '11111111-1111-4111-8111-111111111111'
  const terminal = `structured-agent-session-${session}`
  const tabId = `agent-session:${session}`
  const shown: string[] = []
  const runtime = windowRuntime({
    focusEditorTab: (id, workspace, options) => {
      if (options && 'userInitiated' in options) {
        shown.push(`${workspace} ${id}`)
      }
    }
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS })
  const request = {
    id: 'focus',
    authToken: 'local',
    method: 'terminal.focus',
    params: { terminal, navigation: 'host' }
  }
  const previous = getStructuredAgentSessionHost()
  let visible = true
  let surfaceId = terminal
  const location = { workspaceId: WORKTREE_ID, executionHostId: 'local' }
  runtime.projectStructuredAgentSessionTab({
    workspaceId: WORKTREE_ID,
    sessionId: session,
    agent: 'codex',
    activate: false
  })
  const host = {
    sessionAgent: () => 'codex',
    isSessionTabVisible: (id: string) => visible && id === session,
    getSessionTabId: () => surfaceId,
    deps: { store: { getConversation: () => ({ location }) } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host's tab and conversation reads are needed.
  setStructuredAgentSessionHost(host as never)
  try {
    for (const handle of [terminal, tabId]) {
      const params = { ...request.params, terminal: handle }
      const result = await dispatcher.dispatch({ ...request, params })
      expect(result.ok && result.result).toEqual({
        focus: { handle, worktreeId: WORKTREE_ID, tabId }
      })
      expect(shown.splice(0)).toEqual([`${WORKTREE_ID} ${tabId}`])
      // A fresh chat may have an independently reserved desktop surface.
      surfaceId = 'reserved-tab'
    }
    const paired = await dispatcher.dispatch(request, {
      pairedDeviceId: 'desk',
      clientKind: 'runtime'
    })
    expect(paired.ok).toBe(false)
    const stale = { ok: false, error: { code: 'terminal_handle_stale' } }
    location.executionHostId = 'remote'
    expect(await dispatcher.dispatch(request)).toMatchObject(stale)
    location.executionHostId = 'local'
    location.workspaceId = 'repo::/other'
    expect(await dispatcher.dispatch(request)).toMatchObject(stale)
    location.workspaceId = WORKTREE_ID
    surfaceId = 'agent-chat-tab-v1-reopened'
    expect(await dispatcher.dispatch(request)).toMatchObject(stale)
    surfaceId = terminal
    visible = false
    expect(await dispatcher.dispatch(request)).toMatchObject(stale)
    expect(shown).toEqual([])
  } finally {
    setStructuredAgentSessionHost(previous)
  }
})

it.each([
  // [what the window's send returned, navigated]
  [true, true],
  [false, false],
  // A notifier that reports nothing is not a confirmed navigation, as with activateWorktree.
  [undefined, false]
] as const)('a leaf focus whose send returned %s reports navigated %s', async (sent, navigated) => {
  const focusTerminal = () => sent
  const response = await focus(focusRuntime({ focusTerminal }))
  expect(response.ok ? response.result : response.error).toEqual({
    focus: { handle: 'term_scan', tabId: 'tab', worktreeId: WORKTREE_ID, navigated }
  })
})

it.each([
  // [what the window answered to a live terminal reveal, navigated]
  [{ tabId: 'tab', title: 'scan' }, true],
  // A notifier that answers nothing is not a confirmed reveal.
  [undefined, false]
] as const)(
  'a live terminal reveal answered %o reports navigated %s',
  async (answer, navigated) => {
    // The notifier contract lets a reveal answer synchronously, and only a synchronous answer may be void.
    const revealTerminalSession = () => answer
    const response = await focus(focusRuntime({ revealTerminalSession }, true))
    expect(response.ok ? response.result : response.error).toEqual({
      focus: { handle: 'term_scan', tabId: 'tab', worktreeId: WORKTREE_ID, navigated }
    })
  }
)
