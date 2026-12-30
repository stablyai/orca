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

// Splitting the tab while confirmation is open used to delete the whole tab, including the new sibling.
it('closes only the source leaf when a sibling split is added during confirmation', async () => {
  seedSinglePane()
  const steps: string[] = []
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
    async () => ({ terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run' } }) as never
  )
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    addSiblingPane()
    if (!options.beforeClose || options.beforeClose()) {
      steps.push('whole tab closed')
    } else {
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
      refused: () => void steps.push('refused')
    },
    new AbortController().signal
  )

  expect(closed).toBe(true)
  expect(steps).toEqual(['closing', `split closed:${LEAF}`])
})

it('switches to split-pane close when a sibling appears before confirmation starts', async () => {
  seedSinglePane()
  const steps: string[] = []
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(async (_, method) => {
    if (method === 'terminal.resolvePane') {
      addSiblingPane()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
    return { terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run' } } as never
  })
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation(() => {
    steps.push('whole tab closed')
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
      refused: () => void steps.push('refused')
    },
    new AbortController().signal
  )

  expect(closed).toBe(true)
  expect(steps).toEqual(['closing', `split closed:${LEAF}`])
})
