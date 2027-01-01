// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'
import { act, renderHook } from '@testing-library/react'
import { awaitsCodexRestartAnswer, blocksCodexPaneInput } from './codex-restart-notice-state'
import { usePaneAccountRestartStartup } from './use-pane-account-restart-startup'
import { useReadyPaneAccountRestarts } from './use-ready-pane-account-restarts'
import { toast } from 'sonner'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { sweepUnclaimedCodexPaneRestarts } from './detached/codex-detached-pane-restart'
import { useAppStore } from '@/store/index'
import * as processInspection from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import * as hostFacts from '@/runtime/hosts/platform/execution-host-facts'
import type { CodexRestartConsent } from '@/store/terminals/terminal-contracts'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { installCodexDetachedPaneRestartExecutor } from './detached/codex-detached-pane-restart-scheduler'
import * as typingHold from '@/lib/provider-accounts/restart-typing-hold'
import { confirmQueuedAccountRestart } from './pane-account-restart-readiness'
import {
  otherProgramInFront,
  pickRestartableCodexPanes,
  recheckLateCodexRestart,
  restartCodexPanes
} from './codex-restart-foreground-check'

vi.mock('./pane-ownership/codex-restart-main-pane', () => ({ restartPaneOwner: () => 'window' }))

function read(
  foregroundProcess: string | null,
  foregroundPgid = 2,
  verdict: 'live' | 'unverifiable' = 'live'
): TerminalProcessInspection {
  const observation = {
    authorityGeneration: 'g',
    observationEpoch: 1,
    capturedAgeMs: 0,
    ptyId: 'p',
    ptyIncarnationId: 'i'
  }
  const fence = {
    platform: 'posix' as const,
    shellPid: 1,
    shellStartTime: 's',
    tty: 'pts/1',
    foregroundPgid
  }
  return {
    foregroundProcess,
    hasChildProcesses: true,
    foregroundProcessEvidence:
      verdict === 'live'
        ? { ...observation, verdict, processName: null, fence }
        : { ...observation, verdict, reason: 'argv_unreadable' }
  }
}

// A wrong null here lets an account restart kill the user's running program.
describe('otherProgramInFront', () => {
  it('sees a named program, and a job led by a shell only on Linux', () => {
    expect(otherProgramInFront(read('node'), null)).toEqual({ program: 'node' })
    expect(otherProgramInFront(read(null), 'linux')).toEqual({ program: null })
    expect(otherProgramInFront(read('bash'), 'linux')).toEqual({ program: null })
    expect(otherProgramInFront(read('zsh'), 'darwin')).toBeNull()
    expect(otherProgramInFront(read('bash'), null)).toBeNull()
  })

  it("never takes the terminal's own shell for a program, whatever it is called", () => {
    expect(otherProgramInFront(read('ksh93', 1), 'linux')).toBeNull()
    expect(otherProgramInFront(read('-ksh93', 1), null)).toBeNull()
    expect(otherProgramInFront(read('ksh93'), 'linux', '/bin/ksh93')).toEqual({ program: 'ksh93' })
    expect(otherProgramInFront(read('ksh93'), 'darwin', '/bin/ksh93')).toBeNull()
    expect(otherProgramInFront(read('sleep'), 'darwin', '/bin/ksh93')).toEqual({ program: 'sleep' })
  })

  it('lets Codex, a bare prompt and an unclear answer through', () => {
    expect(otherProgramInFront(read('codex-x86_64-unknown-linux-musl'), 'linux')).toBeNull()
    expect(otherProgramInFront(read('bash', 1), 'linux')).toBeNull()
    expect(otherProgramInFront(read(null, 1), 'linux')).toBeNull()
    expect(otherProgramInFront(read('sleep', 2, 'unverifiable'), 'linux')).toBeNull()
    expect(
      otherProgramInFront({ foregroundProcess: 'sleep', hasChildProcesses: true }, 'linux')
    ).toBeNull()
  })
})

// A mistake here restarts a terminal twice, unchecked, or never.
describe('restartCodexPanes', () => {
  const PTYS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']
  const leaf = (index: number) => `${String(index + 1).repeat(8)}-1111-4111-8111-111111111111`
  const notice = { previousAccountLabel: 'one', nextAccountLabel: 'two' }
  let answers: Record<string, (inspection: TerminalProcessInspection) => void> = {}

  const pending = () => Object.keys(useAppStore.getState().pendingPaneAccountRestarts)
  const notices = () => useAppStore.getState().codexRestartNoticeByPtyId
  const asked = () => vi.mocked(processInspection.inspectRuntimeTerminalProcess).mock.calls.length

  beforeEach(() => {
    vi.useFakeTimers()
    answers = {}
    vi.spyOn(hostFacts, 'resolveWorktreeExecutionHostPlatform').mockReturnValue({
      kind: 'known',
      platform: 'linux',
      hostKind: 'local'
    })
    vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockImplementation(
      (ptyId) => new Promise((resolve) => (answers[ptyId!] = resolve))
    )
    useAppStore.setState({
      tabsByWorktree: {
        wt: PTYS.map((ptyId, sortOrder) => ({
          id: `tab-${ptyId}`,
          ptyId,
          worktreeId: 'wt',
          title: 'Codex',
          customTitle: null,
          color: null,
          sortOrder,
          createdAt: 1
        }))
      },
      ptyIdsByTabId: Object.fromEntries(PTYS.map((ptyId) => [`tab-${ptyId}`, [ptyId]])),
      terminalLayoutsByTabId: Object.fromEntries(
        PTYS.map((ptyId, index) => [
          `tab-${ptyId}`,
          {
            root: { type: 'leaf' as const, leafId: leaf(index) },
            ptyIdsByLeafId: { [leaf(index)]: ptyId },
            activeLeafId: leaf(index),
            expandedLeafId: null
          }
        ])
      ),
      codexRestartNoticeByPtyId: Object.fromEntries(PTYS.map((ptyId) => [ptyId, notice])),
      pendingPaneAccountRestarts: {}
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('reopens the prompt when a mounted pane cannot restart a deleted copy', async () => {
    const tabId = 'tab-p1'
    const leafId = leaf(0)
    const paneKey = makePaneKey(tabId, leafId)
    const { settings, consumePendingPaneAccountRestart } = useAppStore.getState()
    const [tab] = useAppStore.getState().tabsByWorktree.wt
    useAppStore.setState({
      tabsByWorktree: { wt: [{ ...tab, launchAgent: 'codex', launchAgentCopy: 'codex.work' }] },
      settings: { ...getDefaultSettings('/tmp'), agentCopies: [] }
    })
    useAppStore
      .getState()
      .registerAgentLaunchConfig(
        paneKey,
        { agentCopy: 'codex.work', agentCommand: 'work-cli', agentArgs: '', agentEnv: {} },
        { agentType: 'codex', tabId, leafId, terminalHandle: 'p1' }
      )
    vi.spyOn(processInspection, 'isPromptEditorOpenInTerminal').mockResolvedValue(false)
    const pane = { id: 1, leafId, container: document.createElement('div') }
    const handleRestartPane = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mounted restart reads one pane, its transport and the queue action.
    const groups: Pick<TerminalPaneGroups, 'tabSurface' | 'paneHost' | 'storeActions'> = {
      tabSurface: { tabId, worktreeId: 'wt' },
      paneHost: {
        managerRef: { current: { getPanes: () => [pane] } },
        paneTransportsRef: { current: new Map([[1, { getPtyId: () => 'p1' }]]) }
      },
      storeActions: { consumePendingPaneAccountRestart }
    } as never
    const view = renderHook(() => {
      const { buildAccountRestartStartup } = usePaneAccountRestartStartup(groups)
      useReadyPaneAccountRestarts({
        ...groups,
        buildAccountRestartStartup,
        handleRestartPane,
        panePtyLayoutBindings: undefined
      })
    })
    try {
      await act(async () => {
        const picked = pickRestartableCodexPanes(['p1'])
        answers.p1(read('codex'))
        useAppStore.getState().queuePaneAccountRestarts(await picked, 'codex')
      })
      expect(pending()).toEqual([])
      expect(handleRestartPane).not.toHaveBeenCalled()
      expect(awaitsCodexRestartAnswer(notices().p1)).toBe(true)
      act(() => useAppStore.getState().dismissCodexRestartNotices(['p1']))
      expect(blocksCodexPaneInput(notices().p1)).toBe(false)
    } finally {
      view.unmount()
      useAppStore.getState().clearAgentLaunchConfig(paneKey)
      useAppStore.setState({ settings })
    }
  })

  it.each(['missing pane', 'deleted copy'])(
    'keeps an unresolvable detached copy running (%s)',
    async (reason) => {
      const kill = vi.fn(async () => {})
      vi.stubGlobal('api', { pty: { kill } })
      try {
        const { tabsByWorktree, terminalLayoutsByTabId } = useAppStore.getState()
        const [tab] = tabsByWorktree.wt
        useAppStore.setState({
          tabsByWorktree: { wt: [{ ...tab, launchAgent: 'codex', launchAgentCopy: 'codex.work' }] },
          terminalLayoutsByTabId: reason === 'missing pane' ? {} : terminalLayoutsByTabId,
          codexRestartNoticeByPtyId: { p1: { ...notice, restartRequested: true } },
          pendingPaneAccountRestarts: { p1: 'codex' }
        })
        if (reason === 'deleted copy') {
          useAppStore.getState().registerAgentLaunchConfig(
            makePaneKey(tab.id, leaf(0)),
            {
              agentCopy: 'codex.work',
              agentCommand: 'work-cli',
              agentArgs: '',
              agentEnv: {}
            },
            { agentType: 'codex', terminalHandle: 'p1' }
          )
        }
        await sweepUnclaimedCodexPaneRestarts()
        expect(kill).not.toHaveBeenCalled()
        expect(useAppStore.getState().tabsByWorktree.wt[0].ptyId).toBe('p1')
        expect(notices().p1).toEqual(notice)
      } finally {
        useAppStore.getState().clearAgentLaunchConfig(makePaneKey('tab-p1', leaf(0)))
        vi.unstubAllGlobals()
      }
    }
  )

  it('restarts detached Codex without a pane ID beside a copy of another agent', async () => {
    const kill = vi.fn(async () => {})
    vi.stubGlobal('api', { pty: { kill } })
    const [tab] = useAppStore.getState().tabsByWorktree.wt
    try {
      useAppStore.setState({
        tabsByWorktree: {
          wt: [
            {
              ...tab,
              launchAgent: 'claude',
              launchAgentCopy: 'claude.work',
              launchAgentCopiesByLeafId: { [leaf(1)]: 'claude.work' }
            }
          ]
        },
        terminalLayoutsByTabId: {},
        codexRestartNoticeByPtyId: { p1: { ...notice, restartRequested: true } },
        pendingPaneAccountRestarts: { p1: 'codex' }
      })
      await sweepUnclaimedCodexPaneRestarts()
      expect(useAppStore.getState().pendingStartupByTabId[tab.id]?.launchAgent).toBe('codex')
      expect(kill).toHaveBeenCalledWith('p1')
      expect(notices().p1).toBeUndefined()
    } finally {
      useAppStore.getState().consumeTabStartupCommand(tab.id)
      vi.unstubAllGlobals()
    }
  })

  it('warns when a confirmed agy has no saved session and the window still sees a shell', async () => {
    vi.stubGlobal('api', { pty: { confirmForegroundProcess: async () => 'agy' } })
    const before = toast.getToasts().length
    const state = useAppStore.getState()
    state.setPaneForegroundAgent(makePaneKey('tab-p1', leaf(0)), {
      agent: null,
      shellForeground: true
    })
    state.queuePaneAccountRestarts(['p1'], 'antigravity')
    await sweepUnclaimedCodexPaneRestarts()
    vi.unstubAllGlobals()
    expect(pending()).toEqual([])
    expect(toast.getToasts().slice(before)).toMatchObject([{ type: 'warning' }])
  })

  it.each(['claude', 'antigravity', 'codex'] as const)(
    'holds %s for unsent text while its prompt editor is open and restarts it after close',
    async (agent) => {
      const editing = { p1: true }
      vi.stubGlobal('api', {
        pty: {
          confirmForegroundProcess: async () => (agent === 'claude' ? 'claude' : 'agy'),
          isPromptEditorOpen: async (id: string) => id === 'p1' && editing.p1
        }
      })
      const announce = vi.spyOn(typingHold, 'announceHeldTerminal').mockReturnValue()
      const restart = async () => {
        if (agent === 'codex') {
          const picked = pickRestartableCodexPanes(['p1'])
          answers.p1(read('codex'))
          return (await picked).includes('p1')
        }
        useAppStore.getState().queuePaneAccountRestarts(['p1'], agent)
        return confirmQueuedAccountRestart('p1', useAppStore.getState().tabsByWorktree.wt[0])
      }
      expect(await restart()).toBe(false)
      expect(announce.mock.calls).toEqual([[{ agent, worktreeId: 'wt' }]])
      expect(pending()).toEqual([])
      expect(notices().p1).toEqual(notice)
      editing.p1 = false
      expect(await restart()).toBe(true)
      vi.unstubAllGlobals()
    }
  )

  it('never answers a queued agy restart with the read of the Claude it replaced', async () => {
    const reads: ((name: string) => void)[] = []
    const confirmForegroundProcess = () => new Promise<string>((done) => reads.push(done))
    vi.stubGlobal('api', { pty: { confirmForegroundProcess } })
    const state = useAppStore.getState()
    const [tab] = state.tabsByWorktree.wt
    state.queuePaneAccountRestarts(['p1'], 'claude')
    const claude = confirmQueuedAccountRestart('p1', tab)
    state.consumePendingPaneAccountRestart('p1')
    state.queuePaneAccountRestarts(['p1'], 'antigravity')
    const agy = confirmQueuedAccountRestart('p1', tab)
    await vi.advanceTimersByTimeAsync(0)
    reads.forEach((done) => done('claude'))
    expect(await Promise.all([claude, agy])).toEqual([false, false])
    vi.unstubAllGlobals()
  })

  it.each(['history sharing off', 'no known conversation', 'detached'])(
    'stops and starts nothing for Codex with an open prompt editor (%s)',
    async (way) => {
      const pty = { isPromptEditorOpen: async () => true, spawn: vi.fn(), kill: vi.fn() }
      vi.stubGlobal('api', { pty })
      const announce = vi.spyOn(typingHold, 'announceHeldTerminal').mockReturnValue()
      const { settings } = useAppStore.getState()
      if (way === 'history sharing off') {
        useAppStore.setState({
          settings: { ...getDefaultSettings('/tmp'), codexShareHistoryAcrossAccounts: false }
        })
      }
      if (way !== 'no known conversation') {
        const paneKey = makePaneKey('tab-p1', leaf(0))
        useAppStore.setState({
          sleepingAgentSessionsByPaneKey: {
            [paneKey]: {
              paneKey,
              tabId: 'tab-p1',
              worktreeId: 'wt',
              agent: 'codex',
              providerSession: { key: 'session_id', id: '019a0000-0000-7000-8000-000000000001' },
              prompt: '',
              state: 'done',
              capturedAt: 1,
              updatedAt: 1,
              origin: 'live'
            }
          }
        })
      }
      const uninstall = installCodexDetachedPaneRestartExecutor()
      void restartCodexPanes(['p1'])
      answers.p1(read('codex'))
      await vi.runAllTimersAsync()
      if (way === 'detached') {
        await sweepUnclaimedCodexPaneRestarts()
      }
      uninstall()
      vi.unstubAllGlobals()
      useAppStore.setState({ settings, sleepingAgentSessionsByPaneKey: {} })
      expect([pty.spawn.mock.calls, pty.kill.mock.calls, pending()]).toEqual([[], [], []])
      expect(announce.mock.calls).toEqual([[{ agent: 'codex', worktreeId: 'wt' }]])
      expect(notices().p1).toEqual(notice)
    }
  )

  it('restarts every unopened terminal once, one more while four are starting included', async () => {
    const spawned: string[] = []
    const spawn = async ({ replacesPtyId }: { replacesPtyId: string }) => {
      spawned.push(replacesPtyId)
      // ast-grep-ignore: test-no-real-time-wait -- fake timers drive this uneven start time
      await new Promise((resolve) => setTimeout(resolve, 100 + 60 * spawned.length))
      return { id: `new-${replacesPtyId}` }
    }
    vi.stubGlobal('api', { pty: { spawn, kill: async () => {} } })
    const uninstall = installCodexDetachedPaneRestartExecutor()
    void restartCodexPanes(PTYS.slice(0, 6))
    await vi.advanceTimersByTimeAsync(50)
    void restartCodexPanes(['p7'])
    for (const ptyId of PTYS) {
      answers[ptyId](read(ptyId === 'p2' ? 'sleep' : 'codex'))
      await vi.advanceTimersByTimeAsync(40)
      await vi.dynamicImportSettled()
    }
    await vi.runAllTimersAsync()
    uninstall()
    vi.unstubAllGlobals()
    expect(spawned.toSorted()).toEqual(['p1', 'p3', 'p4', 'p5', 'p6', 'p7'])
    expect(asked()).toBe(7)
    expect(pending()).toEqual([])
    expect(notices()).toEqual({ p2: notice })
  })

  it.each([
    ['a Mac', { kind: 'known', platform: 'darwin', hostKind: 'ssh' }],
    ['a machine not known yet', { kind: 'withheld', reason: '', recovery: 'connectSsh' }]
  ] as const)('restarts a bare prompt on %s', async (_, host) => {
    vi.mocked(hostFacts.resolveWorktreeExecutionHostPlatform).mockReturnValue(host)
    void restartCodexPanes(['p1'])
    answers.p1(read('zsh'))
    await vi.advanceTimersByTimeAsync(0)
    expect(pending()).toEqual(['p1'])
  })

  it('drops a click the user or another window answered meanwhile', async () => {
    void restartCodexPanes(PTYS)
    void restartCodexPanes(['p4'])
    const state = useAppStore.getState()
    state.dismissCodexRestartNotices(['p1'])
    state.clearCodexRestartNotice('p2')
    state.updateTabPtyId('tab-p3', 'replaced', 'p3')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pending()).toEqual(['p4', 'p5', 'p6', 'p7'])
    expect(notices().replaced).toEqual(notice)
  })

  it('never restarts onto an account chosen after the click', async () => {
    const switchTo = (nextAccountLabel: string, ...ptyIds: string[]) =>
      useAppStore
        .getState()
        .markCodexRestartNotices(ptyIds.map((ptyId) => ({ ptyId, ...notice, nextAccountLabel })))
    void restartCodexPanes(PTYS.slice(0, 4))
    useAppStore.getState().dismissCodexRestartNotices(['p1', 'p2'])
    switchTo('three', 'p1', 'p2', 'p3')
    switchTo('two', 'p2', 'p4')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pending()).toEqual(['p4'])
    expect(notices().p1).toEqual({ ...notice, nextAccountLabel: 'three' })
    expect(notices().p2).toEqual(notice)
  })

  it('asks again, once, for a restart that waited until its terminal was opened', async () => {
    void restartCodexPanes(['p1'])
    answers.p1(read('codex'))
    await vi.advanceTimersByTimeAsync(9_000)
    expect(recheckLateCodexRestart('p1')).toBe(false)
    expect(pending()).toEqual(['p1'])

    const consent: CodexRestartConsent = {
      originalPtyId: 'p1',
      nextAccountLabel: 'two',
      runtimeLaneKey: 'host',
      tabId: 'tab-p1',
      leafId: leaf(0),
      wasBusyOrUncertain: false,
      wasFresh: false,
      focusOnRestart: false
    }
    useAppStore.setState({
      codexRestartNoticeByPtyId: {
        p1: { ...notice, restartRequested: true, restartConsent: consent }
      }
    })
    expect(recheckLateCodexRestart('p1')).toBe(true)
    expect(pending()).toEqual([])
    answers.p1(read('codex'))
    await vi.advanceTimersByTimeAsync(0)
    expect(pending()).toEqual(['p1'])
    expect(notices().p1?.restartConsent).toEqual({ ...consent, focusOnRestart: true })
    expect(recheckLateCodexRestart('p1')).toBe(false)

    expect(recheckLateCodexRestart('p1')).toBe(true)
    answers.p1(read('sleep'))
    await vi.advanceTimersByTimeAsync(0)
    expect(pending()).toEqual([])
    expect(notices().p1).toEqual(notice)
    expect(asked()).toBe(3)
  })
})
