import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '../../terminal/tab-lifecycle/terminal-tab-actions'
import * as splitClose from '../../right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { closeCliChatResumeTerminal } from './cli-chat-resume-close-terminal'

const LEAF = '11111111-1111-4111-8111-111111111111'
const SIBLING = '22222222-2222-4222-8222-222222222222'

afterEach(() => {
  vi.restoreAllMocks()
})

function seedSinglePane(): void {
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
}

function addSiblingPane(): void {
  useAppStore.setState({
    terminalLayoutsByTabId: {
      'tab-1': {
        root: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', leafId: LEAF },
          second: { type: 'leaf', leafId: SIBLING }
        },
        activeLeafId: SIBLING,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: 'pty', [SIBLING]: 'pty-sibling' }
      }
    }
  })
}

/** Closes a one-pane terminal, on a host that agrees to stop it or not. */
async function close(host: {
  claims?: boolean
  stops: boolean
  claim?: () => Promise<{ typed: number } | null>
}) {
  seedSinglePane()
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

// Splitting the tab while confirmation is open used to delete the whole tab, including the new sibling.
it('closes only the source leaf when a sibling split is added during confirmation', async () => {
  seedSinglePane()
  const steps: string[] = []
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(async (_, method) => {
    if (method === 'terminal.close') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
      return { close: { ptyKilled: true } } as never
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
    return {
      terminal: {
        handle: 'term',
        ptyId: 'pty',
        incarnationId: 'run',
        closing: { typed: 3, claimed: true }
      }
    } as never
  })
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    if (!options.beforeClose) {
      steps.push('whole tab closed')
      return
    }
    addSiblingPane()
    if (!options.beforeClose()) {
      options.onCancel?.()
    }
  })
  vi.spyOn(splitClose, 'closeTerminalSplitPane').mockImplementation((pane) => {
    steps.push(`split closed:${pane.leafId}`)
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
      prepared: () => {},
      closing: () => void steps.push('closing'),
      reopened: () => void steps.push('reopened'),
      refused: () => void steps.push('refused')
    },
    new AbortController().signal
  )

  expect(closed).toBe(true)
  expect(steps).toEqual(['closing', `split closed:${LEAF}`])
})

it('preserves the pane and undoes the move when the host stop is unconfirmed or throws', async () => {
  for (const mode of ['live', 'unverifiable', 'throw'] as const) {
    seedSinglePane()
    const steps: string[] = []
    const step = (name: string) => () => void steps.push(name)
    vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(async (_, method) => {
      if (method === 'terminal.close') {
        if (mode === 'throw') {
          throw new Error('failed kill')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
        return { close: { ptyKilled: false, ptyStopVerdict: mode } } as never
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
      return {
        terminal: {
          handle: 'term',
          ptyId: 'pty',
          incarnationId: 'run',
          closing: { typed: 3, claimed: true }
        }
      } as never
    })
    vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
      if (!options.beforeClose) {
        steps.push('tab closed')
      } else if (!options.beforeClose()) {
        options.onCancel?.()
      }
    })
    const run = () =>
      closeCliChatResumeTerminal(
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
          prepared: () => {},
          closing: step('closing'),
          reopened: step('reopened'),
          refused: step('refused')
        },
        new AbortController().signal
      )
    if (mode === 'throw') {
      await expect(run()).rejects.toThrow('failed kill')
      expect(steps).toEqual(['closing', 'reopened'])
    } else {
      expect(await run()).toBe(false)
      expect(steps).toEqual(['closing', 'reopened', 'refused'])
    }
    expect('pty' in useAppStore.getState().suppressedPtyExitIds).toBe(false)
    vi.restoreAllMocks()
  }
})
