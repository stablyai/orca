// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import * as closeGuard from '@/components/terminal/tab-lifecycle/running-terminal-close-guard'
import * as splitClose from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { useTerminalPaneCloseActions } from '@/components/terminal-pane/layout/close/use-terminal-pane-close-actions'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import * as resumeSource from './cli-chat-resume-source'
import * as resumeAdmission from './cli-chat-resume-close-admission'
import * as cliSourceSupport from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import * as adoptingAgent from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import * as provisionalTab from '@/lib/agent-session/structured-agent-session-provisional-tab'
import * as resumeIdentity from './cli-chat-resume-identity'
import * as resumeFeedback from './cli-chat-resume-feedback'
import { closeCliChatResumeTerminal } from './cli-chat-resume-close-terminal'
import { runCliChatResume } from './cli-chat-resume-run'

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

it('does not fall back to force-closing the tab in closeLeafById when the store already lists a sibling leaf', () => {
  seedSinglePane()
  addSiblingPane()
  const closeTabSpy = vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation(() => {})
  const manager = {
    getNumericIdForLeaf: (id: string) => (id === LEAF ? 1 : null),
    getPanes: () => [{ id: 1 }]
  }
  const { unmount } = renderHook(() =>
    useTerminalPaneCloseActions({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only the members closeLeafById reads.
      tabSurface: { tabId: 'tab-1', worktreeId: 'workspace-1', onCloseTab: () => {} } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies a stale single-pane manager ref for closeLeafById.
      paneHost: {
        managerRef: { current: manager },
        paneTransportsRef: { current: new Map() }
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by closeLeafById.
      dialogs: { pendingCloseConfirmation: null, setPendingCloseConfirmation: () => {} } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by closeLeafById.
      errors: { setTerminalErrorsByPaneId: () => {} } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by closeLeafById.
      storeActions: { updateSettings: async () => {} } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by closeLeafById.
      bannerActions: { clearSessionRestoredBannerForPane: () => {} } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by closeLeafById.
      ptyBindings: { syncPanePtyLayoutBinding: () => {} } as never
    })
  )
  try {
    splitClose.closeTerminalSplitPane({
      paneKey: `tab-1:${LEAF}`,
      worktreeId: 'workspace-1',
      tabId: 'tab-1',
      leafId: LEAF
    })
    expect(closeTabSpy).not.toHaveBeenCalled()
    expect(useAppStore.getState().terminalLayoutsByTabId['tab-1']?.root).toEqual({
      type: 'leaf',
      leafId: SIBLING
    })
  } finally {
    unmount()
  }
})

it('routes through guarded closeTerminalTab when the sibling closes while split confirmation is open', async () => {
  seedSinglePane()
  addSiblingPane()
  const steps: string[] = []
  let closeTabOptions: Parameters<typeof tabActions.closeTerminalTab>[1] | undefined
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
    async () => ({ terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run' } }) as never
  )
  vi.spyOn(closeGuard, 'guardRunningTerminalClose').mockImplementation(({ onClose }) => {
    seedSinglePane()
    onClose()
  })
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    closeTabOptions = options
    steps.push('guarded tab close')
    if (options.beforeClose?.()) {
      steps.push('tab closed')
    }
  })
  vi.spyOn(splitClose, 'closeTerminalSplitPane').mockImplementation(() => {
    steps.push('split closed')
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
    new AbortController().signal,
    false
  )

  expect(closed).toBe(true)
  expect(closeTabOptions?.force).toBeUndefined()
  expect(closeTabOptions?.skipRunningProcessConfirm).toBe(true)
  expect(closeTabOptions?.preserveWorktreeSelection).toBe(true)
  expect(steps).toEqual(['guarded tab close', 'closing', 'tab closed'])
})

it('transfers tab color based on final close scope for both split-to-tab and tab-to-split changes', async () => {
  for (const mode of ['split-to-tab', 'tab-to-split'] as const) {
    seedSinglePane()
    if (mode === 'split-to-tab') {
      addSiblingPane()
    }
    const appliedColors: [string, string | null][] = []
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal colored source and replacement tabs.
      unifiedTabsByWorktree: {
        'workspace-1': [
          {
            id: 'tab-1',
            entityId: 'tab-1',
            contentType: 'terminal',
            worktreeId: 'workspace-1',
            title: 'Codex',
            customTitle: null,
            color: '#3b82f6',
            sortOrder: 0,
            createdAt: 1
          },
          {
            id: 'chat-tab-1',
            entityId: 'chat-session-1',
            contentType: 'agent-session',
            worktreeId: 'workspace-1',
            title: 'Codex',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 2
          }
        ]
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captures transferred tab color.
      setTabColor: ((tabId: string, color: string | null) => {
        appliedColors.push([tabId, color])
      }) as never
    })
    const source: resumeSource.CliChatResumeSource = {
      paneKey: `tab-1:${LEAF}`,
      tabId: 'tab-1',
      workspaceId: 'workspace-1',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'codex',
      providerSessionId: 'conversation'
    }
    vi.spyOn(resumeSource, 'settleCliChatResumeSource').mockResolvedValue(source)
    vi.spyOn(resumeSource, 'isCliChatResumeSourceCurrent').mockReturnValue(true)
    vi.spyOn(cliSourceSupport, 'supportsStructuredAgentSessionCliSource').mockResolvedValue(true)
    vi.spyOn(adoptingAgent, 'adoptingAgentOnHost').mockResolvedValue('codex')
    vi.spyOn(resumeAdmission, 'admitCliChatResumeClose').mockResolvedValue('ask')
    vi.spyOn(resumeIdentity, 'nameChatAfterCliConversation').mockResolvedValue()
    vi.spyOn(resumeFeedback, 'reportCliChatResumeTerminalChanged').mockImplementation(() => {})
    vi.spyOn(resumeFeedback, 'reportCliChatResumeFailure').mockResolvedValue()
    vi.spyOn(provisionalTab, 'beginStructuredAgentSessionProvisionalLaunch').mockImplementation(
      (args) => {
        queueMicrotask(() => args.onTabOpenSettled?.('chat-tab-1'))
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal provisional launch handle.
        return {
          sessionId: 'chat-session-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          settlement: Promise.resolve({ kind: 'structured', sessionId: 'chat-session-1' }),
          cancel: () => {},
          tab: null
        } as never
      }
    )
    vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
      async () => ({ terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run' } }) as never
    )
    vi.spyOn(closeGuard, 'guardRunningTerminalClose').mockImplementation(({ onClose }) => {
      seedSinglePane()
      onClose()
    })
    vi.spyOn(splitClose, 'closeTerminalSplitPane').mockImplementation(() => {})
    vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
      if (mode === 'tab-to-split') {
        addSiblingPane()
      }
      options.beforeClose?.()
    })

    await runCliChatResume(source)

    expect(appliedColors, mode).toEqual(mode === 'split-to-tab' ? [['chat-tab-1', '#3b82f6']] : [])
    vi.restoreAllMocks()
  }
})
