import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '../../terminal/tab-lifecycle/terminal-tab-actions'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { closeCliChatResumeTerminal } from './cli-chat-resume-close-terminal'

const LEAF = '11111111-1111-4111-8111-111111111111'

/** Closes a one-pane terminal, on a host that agrees to stop it or not. */
async function close(host: {
  claims?: boolean
  stops: boolean
  claim?: () => Promise<{ typed: number } | null>
}) {
  useAppStore.setState({
    suppressedPtyExitIds: {},
    tabsByWorktree: {
      'workspace-1': [
        {
          id: 'tab-1',
          ptyId: 'pty',
          worktreeId: 'workspace-1',
          title: 'Codex',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: 'pty' }
      }
    }
  })
  const steps: string[] = []
  const step = (name: string) => () => void steps.push(name)
  const answer = (method: string, params: unknown): unknown => {
    if (method === 'terminal.close') {
      steps.push(`stop at ${JSON.stringify(params).match(/"typed":(\d)/)?.[1]}`)
      return { close: { ptyKilled: host.stops, refused: !host.stops } }
    }
    const closing = { typed: 3, claimed: host.claims ?? true }
    return { terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run', closing } }
  }
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads of the methods it calls.
    async (_, method, params) => answer(method, params) as never
  )
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    if (!options.beforeClose) {
      steps.push('tab closed')
    } else if (!options.beforeClose()) {
      options.onCancel?.()
    }
  })
  const closed = await closeCliChatResumeTerminal(
    {
      paneKey: `tab-1:${LEAF}`,
      tabId: 'tab-1',
      workspaceId: 'workspace-1',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'codex',
      providerSessionId: 'conversation'
    },
    () => true,
    {
      ...(host.claim ? { claim: host.claim } : {}),
      prepared: () => {},
      closing: step('closing'),
      reopened: step('reopened'),
      refused: step('refused')
    },
    new AbortController().signal
  )
  return { closed, steps, isExitSuppressed: 'pty' in useAppStore.getState().suppressedPtyExitIds }
}

// The tab used to go first, so text the host took during a pause before its stop was lost with it.
it('keeps the tab unless the host stopped the terminal at the count the close began with', async () => {
  expect(await close({ claims: true, stops: true })).toEqual({
    closed: true,
    steps: ['closing', 'stop at 3', 'tab closed'],
    isExitSuppressed: true
  })
  expect(await close({ claims: false, stops: true })).toMatchObject({
    closed: false,
    steps: ['refused']
  })
  expect(await close({ claims: true, stops: false })).toEqual({
    closed: false,
    steps: ['closing', 'stop at 3', 'reopened', 'refused'],
    isExitSuppressed: false
  })
})

it('reads the terminal again when the host kept it, and leaves it open once that says no', async () => {
  const claims = [{ typed: 3 }, { typed: 4 }, null]
  expect(await close({ stops: false, claim: async () => claims.shift() ?? null })).toEqual({
    closed: false,
    steps: ['closing', 'stop at 3', 'reopened', 'closing', 'stop at 4', 'reopened'],
    isExitSuppressed: false
  })
})
