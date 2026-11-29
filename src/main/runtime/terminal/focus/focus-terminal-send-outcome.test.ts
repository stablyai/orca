// terminal.focus reports navigated only for a send a window took or a reveal a window answered.
import { afterEach, expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_LIFECYCLE_METHODS } from '../../rpc/methods/terminal/terminal-lifecycle-methods'

const WORKTREE_ID = 'repo::/scan'
const WINDOW_ID = 7
const LEAF = { tabId: 'tab', worktreeId: WORKTREE_ID, leafId: 'leaf' }

function focusRuntime(notifier: Partial<RuntimeNotifier>, livePty = false): OrcaRuntimeService {
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (id) => id === WINDOW_ID,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  // Only the terminal lookups and the mail database are stubbed; the focus runs for real.
  Object.assign(runtime, {
    getExistingOrchestrationDb: () => null,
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
  runtime.attachWindow(WINDOW_ID)
  runtime.markGraphReady(WINDOW_ID)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focus reaches only the members each test supplies.
  runtime.setNotifier(notifier as RuntimeNotifier)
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

it.each([
  // [what the window's send returned, navigated]
  [true, true],
  [false, false],
  // A notifier that reports nothing is not a confirmed navigation, as with activateWorktree.
  [undefined, false]
] as const)('a leaf focus whose send returned %s reports navigated %s', async (sent, navigated) => {
  const focusTerminal = vi.fn(() => sent)
  const response = await focus(focusRuntime({ focusTerminal }))
  expect(response.ok ? response.result : response.error).toEqual({
    focus: { handle: 'term_scan', tabId: 'tab', worktreeId: WORKTREE_ID, navigated }
  })
  expect(focusTerminal).toHaveBeenCalledWith('tab', WORKTREE_ID, 'leaf')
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
    const revealTerminalSession = vi.fn(() => answer)
    const response = await focus(focusRuntime({ revealTerminalSession }, true))
    expect(response.ok ? response.result : response.error).toEqual({
      focus: { handle: 'term_scan', tabId: 'tab', worktreeId: WORKTREE_ID, navigated }
    })
    expect(revealTerminalSession).toHaveBeenCalledTimes(1)
  }
)
