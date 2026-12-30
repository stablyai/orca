// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import * as closeGuard from '@/components/terminal/tab-lifecycle/running-terminal-close-guard'
import * as splitClose from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
import { useTerminalPaneCloseActions } from '@/components/terminal-pane/layout/close/use-terminal-pane-close-actions'
import { reconcileMountedPanesToLayout } from '@/components/terminal-pane/layout/reconciliation/terminal-pane-frame-reconciliation'
import * as layoutOwnerCommand from '@/runtime/workspace-layout/commands/layout-owner-command'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import * as resumeSource from './cli-chat-resume-source'
import * as resumeAdmission from './cli-chat-resume-close-admission'
import * as cliSourceSupport from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import * as adoptingAgent from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import * as provisionalTab from '@/lib/agent-session/structured-agent-session-provisional-tab'
import * as resumeIdentity from './cli-chat-resume-identity'
import * as resumeFeedback from './cli-chat-resume-feedback'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { readNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { closeCliChatResumeTerminal } from './cli-chat-resume-close-terminal'
import { runCliChatResume } from './cli-chat-resume-run'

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

it('rolls back only when the exact incarnation is confirmed live and keeps the replacement otherwise', async () => {
  type StopFault = 'live' | 'unverifiable' | 'missing' | 'throw'
  type ProbeState =
    | 'live'
    | 'gone'
    | 'replaced'
    | 'unreachable'
    | 'disconnected'
    | 'disconnected-absent'
    | 'missing-incarnation'
    | 'no-connected-pty'
  const cases: readonly [StopFault, ProbeState, boolean, boolean, boolean][] = [
    ['live', 'live', true, false, false],
    ['unverifiable', 'live', true, false, false],
    ['throw', 'live', true, false, false],
    ['unverifiable', 'gone', false, true, true],
    ['missing', 'gone', false, true, true],
    ['throw', 'gone', false, true, true],
    ['unverifiable', 'replaced', false, true, false],
    ['unverifiable', 'unreachable', false, false, false],
    ['throw', 'unreachable', false, false, false],
    ['unverifiable', 'disconnected', false, false, false],
    ['unverifiable', 'disconnected-absent', false, false, false],
    ['unverifiable', 'missing-incarnation', false, false, false],
    ['throw', 'no-connected-pty', false, false, false]
  ]

  for (const [fault, probe, expectRollback, expectClosed, expectSurfaceClose] of cases) {
    seedSinglePane()
    const steps: string[] = []
    const step = (name: string) => () => void steps.push(name)
    let stopCalled = false
    vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(async (_, method) => {
      if (method === 'terminal.close') {
        stopCalled = true
        if (fault === 'throw') {
          throw new Error('failed kill')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
        return {
          close:
            fault === 'missing' ? { ptyKilled: false } : { ptyKilled: false, ptyStopVerdict: fault }
        } as never
      }
      if (method === 'terminal.resolvePane' && stopCalled) {
        if (probe === 'gone') {
          throw new Error('terminal_not_found')
        }
        if (probe === 'unreachable') {
          throw new Error('connection lost')
        }
        if (probe === 'replaced') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields reconciliation reads.
          return {
            terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run-2', connected: true }
          } as never
        }
        if (probe === 'disconnected') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates lost contact for the matching incarnation.
          return {
            terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run', connected: false }
          } as never
        }
        if (probe === 'disconnected-absent') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates disconnected absent PTY.
          return {
            terminal: { handle: 'term', ptyId: null, connected: false }
          } as never
        }
        if (probe === 'missing-incarnation') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates missing incarnation identity.
          return {
            terminal: { handle: 'term', ptyId: 'pty', incarnationId: null, connected: true }
          } as never
        }
      }
      if (method === 'terminal.inspectProcess') {
        if (probe === 'gone') {
          throw new Error('terminal_gone')
        }
        if (probe === 'unreachable') {
          throw new Error('connection lost')
        }
        if (probe === 'no-connected-pty') {
          throw new Error('no_connected_pty')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields reconciliation reads.
        return {
          process: {
            foregroundProcess: 'codex',
            hasChildProcesses: true,
            childProcessEvidence: 'children'
          }
        } as never
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
      return {
        terminal: {
          handle: 'term',
          ptyId: 'pty',
          incarnationId: 'run',
          connected: true,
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
    if (expectClosed) {
      expect(await run(), `${fault}/${probe}`).toBe(true)
      expect(steps, `${fault}/${probe}`).toEqual(
        expectSurfaceClose ? ['closing', 'tab closed'] : ['closing']
      )
    } else if (expectRollback) {
      if (fault === 'throw') {
        await expect(run(), `${fault}/${probe}`).rejects.toThrow('failed kill')
        expect(steps, `${fault}/${probe}`).toEqual(['closing', 'reopened'])
      } else {
        expect(await run(), `${fault}/${probe}`).toBe(false)
        expect(steps, `${fault}/${probe}`).toEqual(['closing', 'reopened', 'refused'])
      }
    } else {
      await expect(run(), `${fault}/${probe}`).rejects.toThrow()
      expect(steps, `${fault}/${probe}`).toEqual(['closing'])
    }
    expect('pty' in useAppStore.getState().suppressedPtyExitIds, `${fault}/${probe}`).toBe(false)
    vi.restoreAllMocks()
  }
})

it('keeps replacement chat and saved draft on uncertain stop and verifies live text on rollback', async () => {
  const cases = [
    ['unverifiable', 'gone', '', true, true, '', 'keep lost reply'],
    ['unverifiable', 'unreachable', '', true, false, '', 'keep lost reply'],
    ['unverifiable', 'disconnected', '', true, false, '', 'keep lost reply'],
    ['throw', 'gone', '', true, true, '', 'keep lost reply'],
    ['throw', 'unreachable', '', true, false, '', 'keep lost reply'],
    ['live', 'live', 'keep lost reply', false, false, '', ''],
    ['live', 'live', '', false, false, 'keep lost reply', '']
  ] as const

  for (const [
    fault,
    probe,
    liveLine,
    keepChat,
    closeSource,
    expectedSource,
    expectedDest
  ] of cases) {
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    seedSinglePane()
    const dropped: string[] = []
    const paneKey = `tab-1:${LEAF}`
    vi.spyOn(useAppStore.getState().agentStatusByPaneKey, 'get').mockImplementation((key) =>
      key === paneKey
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal idle status entry for readyTerminalForChat.
          ({ state: 'done', providerSession: { id: 'conversation' } } as never)
        : undefined
    )
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal unified tab entry for chatTabId lookup.
      unifiedTabsByWorktree: {
        'workspace-1': [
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: records whether runCliChatResume drops the replacement tab.
      closeUnifiedTab: ((tabId: string) => {
        dropped.push(tabId)
      }) as never
    })
    const source: resumeSource.CliChatResumeSource = {
      paneKey,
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
    vi.spyOn(resumeAdmission, 'admitCliChatResumeClose').mockResolvedValue('close')
    vi.spyOn(resumeIdentity, 'nameChatAfterCliConversation').mockResolvedValue()
    vi.spyOn(resumeFeedback, 'reportCliChatResumeTerminalChanged').mockImplementation(() => {})
    vi.spyOn(resumeFeedback, 'reportCliChatResumeFailure').mockResolvedValue()
    let gatePromise: Promise<unknown> | undefined
    vi.spyOn(provisionalTab, 'beginStructuredAgentSessionProvisionalLaunch').mockImplementation(
      (args) => {
        gatePromise = args.hooks.createAfter
        queueMicrotask(() => args.onTabOpenSettled?.('chat-tab-1'))
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal provisional launch handle for createAfter verification.
        return {
          sessionId: 'chat-session-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          settlement: Promise.resolve({ kind: 'structured', sessionId: 'chat-session-1' }),
          cancel: () => {},
          tab: null
        } as never
      }
    )
    let stopCalled = false
    vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(async (_, method) => {
      if (method === 'terminal.close') {
        stopCalled = true
        if (fault === 'throw') {
          throw new Error('failed kill')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
        return { close: { ptyKilled: false, ptyStopVerdict: fault } } as never
      }
      if (method === 'terminal.resolvePane' && stopCalled) {
        if (probe === 'gone') {
          throw new Error('terminal_not_found')
        }
        if (probe === 'unreachable') {
          throw new Error('connection lost')
        }
        if (probe === 'disconnected') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates lost contact for the matching incarnation.
          return {
            terminal: { handle: 'term', ptyId: 'pty', incarnationId: 'run', connected: false }
          } as never
        }
      }
      const line = stopCalled ? liveLine : 'keep lost reply'
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers only the fields the close reads.
      return {
        terminal: {
          handle: 'term',
          ptyId: 'pty',
          incarnationId: 'run',
          connected: true,
          composer: { line, typed: 3 },
          closing: { typed: 3, claimed: true }
        }
      } as never
    })
    let closedSourceSurface = false
    vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
      if (!options.beforeClose) {
        closedSourceSurface = true
      } else if (!options.beforeClose()) {
        options.onCancel?.()
      }
    })

    await runCliChatResume(source, null)

    const label = `${fault}/${probe}/${liveLine || 'empty'}`
    expect(await gatePromise, label).toBe(keepChat)
    expect(dropped, label).toEqual(keepChat ? [] : ['chat-tab-1'])
    expect(closedSourceSurface, label).toBe(closeSource)
    expect(readNativeChatDraftCache(paneKey), label).toBe(expectedSource)
    expect(
      readNativeChatDraftCache(structuredAgentSessionDraftScopeKey('chat-session-1')),
      label
    ).toBe(expectedDest)
    clearNativeChatComposerDraftsForTests()
    vi.restoreAllMocks()
  }
})

it('materializes and keeps an unmounted store sibling instead of orphaning it or force-closing the tab', () => {
  for (const layoutOwnerOwned of [false, true] as const) {
    seedSinglePane()
    addSiblingPane()
    const closeTabSpy = vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation(() => {})
    const panes: { id: number; leafId: string; ptyId?: string }[] = [{ id: 1, leafId: LEAF }]
    let nextPaneId = 2
    const suppressLayoutPersistRef = { current: false }
    const suppressStatesDuringMount: boolean[] = []
    const mountPane = (leafId: string, ptyId?: string) => {
      suppressStatesDuringMount.push(suppressLayoutPersistRef.current)
      const pane = { id: nextPaneId++, leafId, ...(ptyId ? { ptyId } : {}) }
      panes.push(pane)
      return pane
    }
    const manager = {
      getNumericIdForLeaf: (id: string) => panes.find((pane) => pane.leafId === id)?.id ?? null,
      getLeafId: (paneId: number) => panes.find((pane) => pane.id === paneId)?.leafId ?? null,
      getPanes: () => [...panes],
      applyLayoutGeometry: () => false,
      splitPaneAroundLeafIds: (
        _sourceLeafIds: readonly string[],
        _fallbackPaneId: number,
        _direction: 'vertical' | 'horizontal',
        opts?: { leafId?: string; ptyId?: string }
      ) => (opts?.leafId ? mountPane(opts.leafId, opts.ptyId) : null),
      splitPane: (
        _paneId: number,
        _direction: 'vertical' | 'horizontal',
        opts?: { leafId?: string; ptyId?: string }
      ) => (opts?.leafId ? mountPane(opts.leafId, opts.ptyId) : null),
      closePane: (paneId: number) => {
        const index = panes.findIndex((pane) => pane.id === paneId)
        if (index !== -1) {
          panes.splice(index, 1)
        }
      }
    }
    vi.spyOn(layoutOwnerCommand, 'sendLayoutCommandToOwner').mockImplementation(() => {
      return layoutOwnerOwned
    })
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
        ptyBindings: { syncPanePtyLayoutBinding: () => {} } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: verifies sibling materialization suppresses layout write-back.
        persistence: { suppressLayoutPersistRef } as never
      })
    )
    try {
      splitClose.closeTerminalSplitPane({
        paneKey: `tab-1:${LEAF}`,
        worktreeId: 'workspace-1',
        tabId: 'tab-1',
        leafId: LEAF
      })
      if (layoutOwnerOwned) {
        const changed = reconcileMountedPanesToLayout({
          tabId: 'tab-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: implements the PaneManager members reconcileMountedPanesToLayout calls.
          manager: manager as never,
          layout: {
            root: { type: 'leaf', leafId: SIBLING },
            activeLeafId: SIBLING,
            expandedLeafId: null,
            ptyIdsByLeafId: { [SIBLING]: 'pty-sibling' }
          },
          isAttached: () => true,
          isExpanded: false,
          movedToAnotherTab: () => false,
          closePane: (paneId) => manager.closePane(paneId)
        })
        expect(changed).toBe(true)
      }
      expect(closeTabSpy).not.toHaveBeenCalled()
      expect(panes).toEqual([{ id: 2, leafId: SIBLING, ptyId: 'pty-sibling' }])
      expect(suppressStatesDuringMount).toEqual([true])
      expect(suppressLayoutPersistRef.current).toBe(false)
    } finally {
      unmount()
      vi.restoreAllMocks()
    }
  }
})

it('routes through guarded closeTerminalTab when the sibling closes while split confirmation is open', async () => {
  seedSinglePane()
  addSiblingPane()
  const steps: string[] = []
  let closeTabOptions: Parameters<typeof tabActions.closeTerminalTab>[1] | undefined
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
  vi.spyOn(closeGuard, 'guardRunningTerminalClose').mockImplementation(({ onClose }) => {
    seedSinglePane()
    onClose()
  })
  vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
    if (!options.beforeClose) {
      steps.push('tab closed')
      return
    }
    closeTabOptions = options
    steps.push('guarded tab close')
    if (!options.beforeClose()) {
      options.onCancel?.()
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
      reopened: () => void steps.push('reopened'),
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
    vi.spyOn(closeGuard, 'guardRunningTerminalClose').mockImplementation(({ onClose }) => {
      seedSinglePane()
      onClose()
    })
    vi.spyOn(splitClose, 'closeTerminalSplitPane').mockImplementation(() => {})
    vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
      if (mode === 'tab-to-split' && options.beforeClose) {
        addSiblingPane()
      }
      options.beforeClose?.()
    })

    await runCliChatResume(source, null)

    expect(appliedColors, mode).toEqual(mode === 'split-to-tab' ? [['chat-tab-1', '#3b82f6']] : [])
    vi.restoreAllMocks()
  }
})
