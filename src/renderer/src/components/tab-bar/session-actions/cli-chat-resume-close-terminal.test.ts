import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '../../terminal/tab-lifecycle/terminal-tab-actions'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { closeCliChatResumeTerminal } from './cli-chat-resume-close-terminal'

const LEAF = '11111111-1111-4111-8111-111111111111'

/** Closes a one-pane terminal; the host refuses its first `refusals` attempts to stop it. */
async function close(given: { claims: (number | null)[]; refusals?: number }) {
  useAppStore.setState({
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
  let refusals = given.refusals ?? 0
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(async (_, method, params) => {
    if (method === 'terminal.close') {
      const refused = refusals-- > 0
      const { closing } = params as { closing: { id: string; typed: number } }
      steps.push(`${refused ? 'host keeps' : 'host stops'} ${closing.id}@${closing.typed}`)
      return { close: { handle: 'term', tabId: 'tab-1', ptyKilled: !refused, refused } } as never
    }
    return { terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run' } } as never
  })
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    if (!options.beforeClose) {
      steps.push('tab closed')
    } else if (!options.beforeClose()) {
      options.onCancel?.()
    }
  })
  let attempt = 0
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
      claim: async () => {
        const typed = given.claims[attempt++] ?? null
        return typed === null ? null : { id: `claim-${attempt}`, typed, hostHolds: true }
      },
      release: () => {},
      prepared: () => {},
      closing: () => {
        steps.push('closing')
      },
      reopened: () => {
        steps.push('reopened')
      },
      refused: () => {}
    },
    new AbortController().signal
  )
  return { closed, steps, isExitSuppressed: 'pty' in useAppStore.getState().suppressedPtyExitIds }
}

it('leaves the terminal open when the last read before the close says no', async () => {
  expect(await close({ claims: [null] })).toMatchObject({ closed: false, steps: [] })
})

// The tab used to go first, so text the host took during a pause here was lost with it.
it('keeps the tab until the host agrees to stop, and reads again what it refused to lose', async () => {
  expect(await close({ claims: [3, 4], refusals: 1 })).toEqual({
    closed: true,
    steps: [
      'closing',
      'host keeps claim-1@3',
      'reopened',
      'closing',
      'host stops claim-2@4',
      'tab closed'
    ],
    isExitSuppressed: true
  })
  useAppStore.setState({ suppressedPtyExitIds: {} })
  expect(await close({ claims: [3, null], refusals: 1 })).toEqual({
    closed: false,
    steps: ['closing', 'host keeps claim-1@3', 'reopened'],
    isExitSuppressed: false
  })
})
