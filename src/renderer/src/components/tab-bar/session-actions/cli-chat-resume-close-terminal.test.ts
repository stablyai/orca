import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '../../terminal/tab-lifecycle/terminal-tab-actions'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { closeCliChatResumeTerminal } from './cli-chat-resume-close-terminal'

const LEAF = '11111111-1111-4111-8111-111111111111'

it('reads the terminal again after the pinned question, and leaves it open when that says no', async () => {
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
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockResolvedValue({
    terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run' }
  })
  const steps: string[] = []
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    steps.push('asked')
    if (options.beforeClose?.()) {
      steps.push('closed')
    } else {
      options.onCancel?.()
    }
  })
  const closed = await closeCliChatResumeTerminal(
    {
      paneKey: `tab-1:${LEAF}`,
      tabId: 'tab-1',
      workspaceId: 'workspace-1',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'claude',
      providerSessionId: 'conversation'
    },
    () => true,
    {
      recheck: async () => {
        steps.push('read again')
        return false
      },
      prepared: () => {},
      closing: () => {},
      refused: () => {}
    },
    new AbortController().signal
  )
  expect(closed).toBe(false)
  expect(steps).toEqual(['asked', 'read again'])
})
