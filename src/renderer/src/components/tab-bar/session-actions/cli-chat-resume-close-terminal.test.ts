import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import * as tabActions from '../../terminal/tab-lifecycle/terminal-tab-actions'
import * as splitClose from '../../right-sidebar/ai-vault/session-actions/ai-vault-unmounted-split-close'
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
  type ProbeState = 'live' | 'gone' | 'replaced' | 'unreachable'
  const cases: {
    fault: StopFault
    probe: ProbeState
    expectRollback: boolean
    expectClosed: boolean
    expectSurfaceClose: boolean
  }[] = [
    {
      fault: 'live',
      probe: 'live',
      expectRollback: true,
      expectClosed: false,
      expectSurfaceClose: false
    },
    {
      fault: 'unverifiable',
      probe: 'live',
      expectRollback: true,
      expectClosed: false,
      expectSurfaceClose: false
    },
    {
      fault: 'throw',
      probe: 'live',
      expectRollback: true,
      expectClosed: false,
      expectSurfaceClose: false
    },
    {
      fault: 'unverifiable',
      probe: 'gone',
      expectRollback: false,
      expectClosed: true,
      expectSurfaceClose: true
    },
    {
      fault: 'missing',
      probe: 'gone',
      expectRollback: false,
      expectClosed: true,
      expectSurfaceClose: true
    },
    {
      fault: 'throw',
      probe: 'gone',
      expectRollback: false,
      expectClosed: true,
      expectSurfaceClose: true
    },
    {
      fault: 'unverifiable',
      probe: 'replaced',
      expectRollback: false,
      expectClosed: true,
      expectSurfaceClose: false
    },
    {
      fault: 'unverifiable',
      probe: 'unreachable',
      expectRollback: false,
      expectClosed: false,
      expectSurfaceClose: false
    },
    {
      fault: 'throw',
      probe: 'unreachable',
      expectRollback: false,
      expectClosed: false,
      expectSurfaceClose: false
    }
  ]

  for (const { fault, probe, expectRollback, expectClosed, expectSurfaceClose } of cases) {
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
      }
      if (method === 'terminal.inspectProcess') {
        if (probe === 'gone') {
          throw new Error('terminal_gone')
        }
        if (probe === 'unreachable') {
          throw new Error('connection lost')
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
    ['unverifiable', 'gone', '', true, '', 'keep lost reply'],
    ['unverifiable', 'unreachable', '', true, '', 'keep lost reply'],
    ['throw', 'gone', '', true, '', 'keep lost reply'],
    ['throw', 'unreachable', '', true, '', 'keep lost reply'],
    ['live', 'live', 'keep lost reply', false, '', ''],
    ['live', 'live', '', false, 'keep lost reply', '']
  ] as const

  for (const [fault, probe, liveLine, keepChat, expectedSource, expectedDest] of cases) {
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
    vi.spyOn(tabActions, 'closeTerminalTab').mockImplementation((_, options) => {
      if (options.beforeClose && !options.beforeClose()) {
        options.onCancel?.()
      }
    })

    await runCliChatResume(source, null)

    const label = `${fault}/${probe}/${liveLine || 'empty'}`
    expect(await gatePromise, label).toBe(keepChat)
    expect(dropped, label).toEqual(keepChat ? [] : ['chat-tab-1'])
    expect(readNativeChatDraftCache(paneKey), label).toBe(expectedSource)
    expect(
      readNativeChatDraftCache(structuredAgentSessionDraftScopeKey('chat-session-1')),
      label
    ).toBe(expectedDest)
    clearNativeChatComposerDraftsForTests()
    vi.restoreAllMocks()
  }
})
